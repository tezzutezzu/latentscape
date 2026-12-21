# Agent skills

Task-sized workflows for this repository. Each skill is a folder with a
`SKILL.md` (`name` + `description` frontmatter) grounded in the actual code.

| Skill | When to use |
|---|---|
| [`import-images`](import-images/SKILL.md) | Bring a folder of images into `sets/<set>/`. |
| [`rebuild-catalog`](rebuild-catalog/SKILL.md) | Added/removed images → embeddings, projections, catalog. |
| [`repack-atlases`](repack-atlases/SKILL.md) | Rebuild the 4096² atlas sheets after `images/` changes. |
| [`run-server`](run-server/SKILL.md) | Start the dev server, verify endpoints, debug failures. |
| [`run-tests`](run-tests/SKILL.md) | Run the Python and JS test suites. |
| [`frontend-threejs`](frontend-threejs/SKILL.md) | Three.js r185 conventions, shader, camera, UI wiring. |

Prerequisites:

- Python venv at `.venv/` — use `.venv/bin/python` or activate it first.
- Node.js 18+ for `npm test`; no npm packages are installed (the viewer loads
  three.js from a CDN).
- Any folder of images works. Nothing here assumes a particular dataset.

Start with [`AGENTS.md`](../../AGENTS.md), then
[`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md) and
[`docs/PIPELINE.md`](../../docs/PIPELINE.md).
