# Third-party notices

This project is MIT-licensed (see [LICENSE](LICENSE)). It depends on the
following open-source packages and models. The licences below were read from
the installed packages and the model cards; keep them in mind when you
redistribute a build.

| Component | Licence | Notes |
|---|---|---|
| [three.js](https://threejs.org/) r185 | MIT | Loaded from jsDelivr by the import map in `index.html`. |
| [PyTorch](https://pytorch.org/) / torchvision | BSD-3-Clause | |
| [open-clip-torch](https://github.com/mlfoundations/open_clip) | MIT | |
| CLIP weights `ViT-B-32` / `laion2b_s34b_b79k` | MIT | Downloaded on first run. |
| [DINOv2](https://github.com/facebookresearch/dinov2) code and weights | Apache-2.0 | `dinov2_vitb14` / `dinov2_vits14`. DINOv3 has a different licence. |
| [scikit-learn](https://scikit-learn.org/) | BSD-3-Clause | |
| [umap-learn](https://github.com/lmcinnes/umap) | BSD-3-Clause | |
| [SciPy](https://scipy.org/) | BSD-3-Clause | `scipy.spatial.cKDTree` for overlap relaxation. |
| [Pillow](https://python-pillow.org/) | MIT-CMU | |
| [FastAPI](https://fastapi.tiangolo.com/) | MIT | |
| [uvicorn](https://www.uvicorn.org/) | BSD-3-Clause | |
| [Inter](https://rsms.me/inter/) | SIL Open Font License 1.1 | Loaded from Google Fonts by `index.html`. |

## Images

No image archive or image set is distributed with this repository. The
`docs/assets/latentscape-demo.gif` recording shows a screenshot of the viewer
with images from the maintainer's archive. The images you point the pipeline
at remain the property of their respective owners; the generated catalog,
atlases and Parallax artifacts are derived from them and inherit whatever
rights apply to the source images.
