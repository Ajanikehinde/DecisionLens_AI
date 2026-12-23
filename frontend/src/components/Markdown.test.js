import React, { act } from "react";
import { createRoot } from "react-dom/client";

// Unit-test the real Markdown component without importing the ESM-only
// parser into Jest. This minimal parser handles the link syntax used
// by these tests; production still uses the real react-markdown library.
jest.mock("react-markdown", () => {
  const React = require("react");

  return {
    __esModule: true,
    default: ({ children, components }) => {
      const text = String(children || "");
      const links = [...text.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)];

      return React.createElement(
        "div",
        null,
        links.map((match, index) =>
          React.createElement(
            components.a,
            {
              href: match[2],
              key: index,
            },
            match[1]
          )
        )
      );
    },
  };
});

jest.mock("remark-gfm", () => ({
  __esModule: true,
  default: () => {},
}));

import Markdown from "./Markdown";

const ROUTE =
  "/api/decisions/decision-123/attachments/attachment-456/download";

let root;
let container;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function renderMarkdown(content, onAttachmentDownload) {
  act(() => {
    root.render(
      <Markdown onAttachmentDownload={onAttachmentDownload}>
        {content}
      </Markdown>
    );
  });
}

test("valid evidence link invokes authenticated download callback", () => {
  const download = jest.fn();

  renderMarkdown(`[E1](${ROUTE})`, download);

  const button = container.querySelector("button");

  expect(button).not.toBeNull();
  expect(button.textContent).toContain("E1");

  act(() => {
    button.click();
  });

  expect(download).toHaveBeenCalledTimes(1);
  expect(download).toHaveBeenCalledWith(
    "decision-123",
    "attachment-456"
  );
});

test("ordinary Markdown links remain hyperlinks", () => {
  const download = jest.fn();

  renderMarkdown(
    "[Documentation](https://example.com/docs)",
    download
  );

  const link = container.querySelector("a");

  expect(link).not.toBeNull();
  expect(link.href).toBe("https://example.com/docs");
  expect(container.querySelector("button")).toBeNull();
  expect(download).not.toHaveBeenCalled();
});

test("unsafe attachment routes cannot invoke download callback", () => {
  const download = jest.fn();

  renderMarkdown(
    "[E1](/api/decisions/../attachments/attachment-456/download)",
    download
  );

  expect(container.querySelector("button")).toBeNull();
  expect(download).not.toHaveBeenCalled();
});

test("Markdown without download handler preserves existing links", () => {
  renderMarkdown(`[E1](${ROUTE})`);

  const link = container.querySelector("a");

  expect(link).not.toBeNull();
  expect(container.querySelector("button")).toBeNull();
  expect(link.getAttribute("href")).toBe(ROUTE);
});
