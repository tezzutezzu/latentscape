---
name: run-tests
description: Run the Python and JavaScript test suites.
---

# Run the tests

```bash
python -m pytest tests/ -v
npm test
```

Python tests (pure Python, no models, no GPU, offline):

| File | Covers |
|---|---|
| `tests/test_parallax.py` | formula parser/tokenizer, Gram-Schmidt, distortion |
| `tests/test_layout.py` | overlap relaxation: separation, duplicates, structure preservation, no-op |
| `tests/test_atlas_aspect.py` | the `pack.py` ↔ shader aspect contract |
| `tests/test_metadata_iptc.py` | EXIF/IPTC/XMP decoding, original lookup by stem |
| `tests/test_sets.py` | set naming, path resolution, overrides |
| `tests/test_set_config.py` | `sets/*/config.json` shape |
| `tests/test_i18n.py` | dictionary parity, placeholders, no orphan keys |
| `tests/test_thumbnails.py`, `test_vocabulary.py` | thumbnails and Parallax vocabulary |

`npm test` runs `tests/js/*.test.mjs` with `node --test`; no npm packages are
needed. It covers the trail store and the planar relaxation.

## Notes

- Run `tests/test_i18n.py` after touching any UI copy.
- There is no automated browser test; validate shader/camera changes in the
  browser.
