# heimenchat

TanStack Start (React, TypeScript) runs on Cloudflare Workers. Use pnpm and the committed lockfile.

## TanStack agent guides

Run `pnpm install` if dependencies are missing. Start with the React Start entry guide, then read only the guides relevant to the change. Paths below are relative to `node_modules/@tanstack/`. If an example conflicts with installed types, check the installed API and run type checking.

| Task | Bundled guide |
| --- | --- |
| React Start entry point | `react-start/skills/react-start/SKILL.md` |
| React routing and links | `react-router/skills/react-router/SKILL.md` |
| Search validation | `router-core/skills/router-core/search-params/SKILL.md` |
| Loaders and caching | `router-core/skills/router-core/data-loading/SKILL.md` |
| SSR and streaming | `router-core/skills/router-core/ssr/SKILL.md` |
| Client and server boundaries | `start-client-core/skills/start-core/execution-model/SKILL.md` |
| Typed server functions | `start-client-core/skills/start-core/server-functions/SKILL.md` |
| Deployment | `start-client-core/skills/start-core/deployment/SKILL.md` |

## Project conventions

- Add file routes under `src/routes/`. Run `pnpm run dev` or `pnpm run build` to regenerate `src/routeTree.gen.ts`. Commit generated changes without editing that file by hand.
- Keep the full HTML document, HeadContent and Scripts in `src/routes/__root.tsx`. Keep router creation in `src/router.tsx` scoped to each request.
- Validate URL inputs with `validateSearch`. Include the search fields that affect loader results in `loaderDeps`.
- Loaders can run in the browser. Put privileged operations behind `createServerFn`, validate untrusted inputs with `.validator()`, and check authorization inside the server boundary. Keep Worker bindings and secrets in server-only modules.
- Default to full SSR. Use `ssr: 'data-only'` for client-rendered views that need server-loaded data, or `ssr: false` for browser-only routes. For streaming, await critical data and render deferred loader promises with `Await` and a fallback.
- Keep the Cloudflare plugin before Start and React in `vite.config.ts`. Worker settings live in `wrangler.jsonc`. Verify runtime APIs against the configured compatibility date and flags.

## Verification

Run `pnpm run build` then `pnpm run check`. For runtime changes use `pnpm run preview` and test the affected routes on the local Worker. For SSR, inspect the initial HTML as well as client navigation. `pnpm run deploy` publishes to Cloudflare.
