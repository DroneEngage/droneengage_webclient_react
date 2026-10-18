#!/usr/bin/env node
/**
 * MP-0240 (AIM-B1) — writes catalog.md next to this script.
 *
 * Thin plain-node entry point: registers the tsx loader (a pinned
 * devDependency — no global tools needed) and runs the TypeScript
 * generator in src/js/core/mission/llm_guide/catalog.ts so the catalog
 * is rendered from the real schema/registry/library sources.
 *
 * Usage: node scripts/llm_guide/catalog.js
 */
require('tsx/cjs');
const fs = require('fs');
const path = require('path');
const { fn_renderCatalog } = require('../../src/js/core/mission/llm_guide/catalog.ts');

const out = path.join(__dirname, 'catalog.md');
fs.writeFileSync(out, fn_renderCatalog());
console.log(`wrote ${out}`);
