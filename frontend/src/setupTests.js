// Test environment shims.
//
// The jsdom environment bundled with react-scripts 5 does not define TextEncoder or
// TextDecoder, but react-router 7 uses them while its module is evaluated, so any test
// that imports a router fails before a single assertion runs. Node has both, so expose
// them. This file is test-only: CRA never includes it in a production build.

import { TextDecoder, TextEncoder } from "util";
import { webcrypto } from "crypto";

if (typeof global.TextEncoder === "undefined") {
  global.TextEncoder = TextEncoder;
}

if (typeof global.TextDecoder === "undefined") {
  global.TextDecoder = TextDecoder;
}

// jsdom 16 exposes no `crypto` at all, so the request-id helper's randomUUID path is
// unreachable in tests. Node's WebCrypto provides the same API the browser does.
if (typeof global.crypto === "undefined") {
  global.crypto = webcrypto;
}
