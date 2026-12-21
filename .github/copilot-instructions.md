# Copilot instructions

Read [`AGENTS.md`](../AGENTS.md) before changing anything. It is the source of
truth for the project map, commands, invariants and verification steps.

Short version:

- Build sets with `python backend/build.py --from <folder> --set <name> --fast`.
- Run `python -m pytest tests/ -v` and `npm test` after code changes.
- Never commit `sets/*/output/`, `sets/*/atlases/`, images or model weights.
- Never hardcode an image set: use `--set` / `?set=` and `sets/<set>/config.json`.
- UI copy goes through `t('area.key')` in `js/i18n.js`.
- Three.js r185, ES modules only; the import map is in `index.html`.
