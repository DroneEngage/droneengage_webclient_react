# droneengage_webclient_react — build / lint / typecheck

    npm run build       # production build (react-scripts build --config-overrides ./webpack.config.js)
    npm run lint        # eslint src
    npm run typecheck   # tsc --noEmit (checks src/js/core/**/* only)
    npm start           # dev server (HTTPS, openssl-legacy-provider)

The build emits warnings from pre-existing code; treat only **errors** as
failures. ESLint config is in `package.json` (`eslintConfig`).

`npm run typecheck` runs TypeScript in check-only mode (`tsc --noEmit`)
scoped to `src/js/core/**/*` by `tsconfig.json` (TASK-06). It does NOT
type-check plain `.js` files (`checkJs: false`) and does NOT add a build
step — CRA/babel still compiles `.ts` files for the bundle. Run it
alongside `npm run lint` in any CI that lints.

`tsconfig.json` pins `moduleResolution: "node"` + `ignoreDeprecations:
"6.0"`. The project pins `typescript@4.9.5` where `"node"` is the only
valid `moduleResolution` that supports `resolveJsonModule`, but newer TS
language servers (5.x, used by IDEs) deprecate `"node"` (now `"node10"`).
`ignoreDeprecations` is a no-op in 4.9.5 and silences the warning in 5.x,
so both the CLI checker and the IDE are happy.

The TASK-06 event-payload factories live in `src/js/events/eventPayloads.js`
(plain JSDoc-typed JS, NOT `.ts`) — an earlier TASK-06 step had promoted
them to `src/js/core/events/eventPayloads.ts`, but that was reverted;
the `.ts` copy is gone and the three importers
(`js_webrtcthin2.js`, `core/protocol/runtime.js`, the batching test) point
back at the original `src/js/events/` path. The `core/protocol/*.ts` and
`core/model/*.ts` files from TASK-06 are unaffected.
