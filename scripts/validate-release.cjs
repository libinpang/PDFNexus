const assert = require("node:assert/strict");
const manifest = require("../manifest.json");
const pkg = require("../package.json");
const lock = require("../package-lock.json");
const versions = require("../versions.json");

assert.match(manifest.id, /^[a-z0-9-]+$/, "manifest.id must be lowercase alphanumeric with hyphens");
assert.ok(!manifest.id.includes("obsidian"), "manifest.id must not contain 'obsidian'");
assert.ok(!manifest.id.endsWith("plugin"), "manifest.id must not end with 'plugin'");
assert.match(manifest.version, /^\d+\.\d+\.\d+$/, "manifest.version must be semver without 'v' prefix");
assert.ok(manifest.description.endsWith("."), "manifest.description must end with a period");
assert.ok(manifest.description.length <= 250, "manifest.description must be <= 250 characters");

assert.equal(pkg.version, manifest.version, "Package and manifest versions must match");
assert.equal(lock.version, manifest.version, "Lockfile and manifest versions must match");
assert.equal(lock.packages[""].version, manifest.version, "Lockfile package version must match manifest");
assert.equal(versions[manifest.version], manifest.minAppVersion, "Update versions.json before releasing");

if (process.env.GITHUB_REF_TYPE === "tag") {
	assert.equal(
		process.env.GITHUB_REF_NAME,
		manifest.version,
		"Tag must match manifest.version exactly (without leading 'v')",
	);
}

console.log(`Release metadata and versions are consistent (${manifest.version}).`);
