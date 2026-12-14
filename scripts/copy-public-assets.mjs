/**
 * Copies third-party runtime files into public/.
 *
 * Chained explicitly in the `dev` and `build` scripts: .npmrc sets
 * ignore-scripts=true, so npm never runs pre/post hooks.
 */
import { cp } from "node:fs/promises";

// Self-host the dotLottie player WASM (same version as the installed JS) so Sillye never
// depends on jsdelivr/unpkg at runtime. Referenced by SillyMascot via setWasmUrl.
await cp(
  new URL(import.meta.resolve("@lottiefiles/dotlottie-web/dotlottie-player.wasm")),
  "public/lottie/dotlottie-player.wasm",
);
console.log("✓ dotlottie wasm → public/lottie");
