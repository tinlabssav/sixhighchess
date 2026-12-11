# Turrifex: notes for Claude

Browser game "Turrifex", based on Six MaKING by József Dorsonczky. Long-term goal: online two-player play with public matchmaking.
See ROADMAP.md (plan and decisions), ARCHITECTURE.md (how the code is organised), PROTOCOL.md (draft online protocol).

## The person you are working with
- Vass Bálint, a physicist, not a web developer and new to git. Do the git work yourself (branches, commits, pull requests) and explain it in plain words,
  one or two sentences. Ask before anything destructive. Tell him exactly what to click on GitHub (for example "Merge pull request").
- Writes English here (also Hungarian). All user-visible text must exist in the six languages (en, hu, de, fr, ru, es).

## Rules you must not change without his confirmation
- The game rules in `src/engine.js` are verified by him (tests T1-T8 and more). Never "fix" rule behaviour. If something looks wrong, ask.
- Do not use the name "Six MaKING" as the product name (rights not cleared). The product name is "Turrifex" (formerly "Six-High Chess"), always with the credit line
  "based on Six MaKING by József Dorsonczky".
- Do not bundle the commercial Abolition font file.

## Conventions
- `npm test` must pass before every commit. `node build.mjs` builds the single-file page `dist/index.html`.
- Engine, clock and room logic stay pure (no DOM, no real timers, time passed in as a number) so a server can reuse them.
- Server messages carry codes, never translated text.
- Small commits, one topic each. Update the docs when the design changes.
- Hosting decision: Cloudflare Workers + Durable Objects (one object per game), but write the room logic as a plain class so a Node adapter stays easy.
