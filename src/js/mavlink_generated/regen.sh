#!/bin/sh
# Regenerate mavlink.mjs from the mavlink XML definitions (NextGen JS generator)
# and re-apply the local patches that make it bundler/browser safe.
#
# Upstream emits, for the browser:
#   import("./local_modules/jspack/jspack.js").then((mod) => jspack = new mod.default())
# which is broken twice: the vendored jspack exports an *instance* (not a
# constructor, so `new mod.default()` throws into a swallowed .catch) and the
# async load races any early parsing. We replace it with a static
# `import ... from 'jspack'` which resolves to the vendored copy through the
# ./node_modules/jspack symlink in webpack, jest and plain Node.
#
# Also, upstream's `require("events")`/`require("util")` (Node-only branch) make
# webpack fail the build since it resolves require() statically. They are
# routed through process.getBuiltinModule()/nodeReq() which webpack cannot
# statically analyse; the branch never runs in the browser anyway.
#
# The output is an ES module (.mjs): babel-loader turns every src/*.js file
# into an ES module for webpack (it injects `import` helpers even for plain
# scripts), so a CommonJS mavlink.js is marked harmony and `module.exports`
# assignments throw "ES Modules may not assign module.exports". Upstream also
# relies on implicit globals (mavlink20 = ...), which throw
# "ReferenceError: mavlink20 is not defined" in a strict ES module - the var
# patch below keeps them module-local.
#
# Usage: ./regen.sh [path-to-mavlink-repo]     (default: <workspace>/mavlink)
set -e

MAVLINK_ROOT="${1:-$(cd "$(dirname "$0")/../../../.." && pwd)/mavlink}"
DIR="$(cd "$(dirname "$0")" && pwd)"

# mavgen only keeps a name that already ends in .js - generate mavlink.js
# (+ mavlink.tests.js) and rename the module to .mjs afterwards.
python3 "$MAVLINK_ROOT/pymavlink/tools/mavgen.py" \
    --lang=JavaScript_NextGen --wire-protocol=2.0 \
    --output="$DIR/mavlink.js" \
    "$MAVLINK_ROOT/message_definitions/v1.0/all.xml"

mv "$DIR/mavlink.js" "$DIR/mavlink.mjs"

# keep the vendored runtime deps reachable as plain node_modules lookups
mkdir -p "$DIR/node_modules"
ln -sfn ../local_modules/jspack "$DIR/node_modules/jspack"
ln -sfn ../local_modules/long    "$DIR/node_modules/long"

python3 - "$DIR/mavlink.mjs" <<'PYEOF'
import sys

path = sys.argv[1]
src = open(path, encoding='utf-8').read()

# static jspack import - hoisted, resolves through ./node_modules/jspack.
# default import = module.exports of the vendored CJS package everywhere
# (webpack, babel-jest, plain Node ESM).
src = "import __vendored_jspackModule from 'jspack';\n\n" + src

old = '''// Handle jspack dependency
let jspack;
if (isNode) {
    jspack = (global && global.jspack) || require("jspack").jspack;
} else {
    import("./local_modules/jspack/jspack.js").then((mod) => {
        jspack = new mod.default()
    }).catch((e) => {
    });
}

// Handle Node.js specific modules
let events, util;
if (isNode) {
    events = require("events");
    util = require("util");
}'''
new = '''// patched by regen.sh: see comment at top of regen.sh -- static vendored
// jspack import; Node core modules routed through getBuiltinModule/nodeReq so
// webpack does not try to statically bundle them.
const nodeReq = (typeof module === 'object' && module.require) ? module.require.bind(module) : null;
const getBuiltin = (typeof process !== 'undefined' && process.getBuiltinModule) ? process.getBuiltinModule.bind(process) : null;
let jspack = ((typeof globalThis !== 'undefined' && globalThis.jspack) || __vendored_jspackModule.jspack);
let events, util;
if (isNode) {
    events = getBuiltin ? getBuiltin("events") : nodeReq("events");
    util = getBuiltin ? getBuiltin("util") : nodeReq("util");
}'''

if old not in src:
    sys.exit('PATCH FAILED: dependency block not found in ' + path)
src = src.replace(old, new, 1)

# ESM export tail: everything from the upstream "Browser and Node.js
# compatible module exports" marker to EOF is replaced. CJS module.exports
# is rejected inside a webpack ES module, and the file ends with this block.
marker = '// Browser and Node.js compatible module exports'
idx = src.find(marker)
if idx < 0:
    sys.exit('PATCH FAILED: export block not found in ' + path)
src = src[:idx] + '''// patched by regen.sh: ESM export - this file is an ES module; webpack and
// babel mark it harmony where CJS module.exports assignments throw.
export { mavlink20, MAVLink20Processor };
if (!isNode) {
    // For browsers, attach to window or use global namespace
    if (typeof window !== 'undefined') {
        window.mavlink20 = mavlink20;
        window.MAVLink20Processor = MAVLink20Processor;
    }
    // Also support global assignment
    if (typeof globalThis !== 'undefined') {
        globalThis.mavlink20 = mavlink20;
        globalThis.MAVLink20Processor = MAVLink20Processor;
    }
}
'''

# Upstream relies on implicit globals (mavlink20 = ..., MAVLinkSigning = ...,
# MAVLink20Processor = ...). In a strict ES module the assignments throw
# "ReferenceError: mavlink20 is not defined". Declare them with var so they
# stay module-local.
for name in ('mavlink20', 'MAVLinkSigning', 'MAVLink20Processor'):
    old3 = '\n' + name + ' = '
    new3 = '\nvar ' + name + ' = '
    if old3 in src:
        src = src.replace(old3, new3, 1)

open(path, 'w', encoding='utf-8').write(src)
print('patched dependency + export blocks in', path)
PYEOF

# the generated test script requires the module by name - point it at .mjs
python3 - "$DIR/mavlink.tests.js" <<'PYEOF'
import sys
path = sys.argv[1]
src = open(path, encoding='utf-8').read()
old = "require('./mavlink.js')"
new = "require('./mavlink.mjs')"
if old not in src:
    sys.exit('PATCH FAILED: tests require not found in ' + path)
open(path, 'w', encoding='utf-8').write(src.replace(old, new, 1))
print('patched tests require in', path)
PYEOF

echo "done."
