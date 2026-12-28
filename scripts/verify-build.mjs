import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import { buildOptions } from "../esbuild.config.mjs";

const prodOptions = {
	...buildOptions,
	sourcemap: false,
	minify: true,
	write: false,
};

const result = await build(prodOptions);
const built = Buffer.from(result.outputFiles[0].contents);
const existing = await readFile(new URL("../main.js", import.meta.url));
assert.deepEqual(built, existing, "main.js must match the production build byte-for-byte");
console.log("Production build reproduced byte-for-byte.");
