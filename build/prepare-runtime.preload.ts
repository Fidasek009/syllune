// Bun test preload (bunfig.toml [test] preload). Top-level await blocks test
// discovery, so public/runtime exists before any test reads it.
import { prepareRuntime } from "./prepare-runtime"

await prepareRuntime()
