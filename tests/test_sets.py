"""Sets: every archive is one folder under sets/ (backend/sets.py + config.py)."""

import sys
from dataclasses import replace
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from config import Config
from sets import DEFAULT_SET, is_valid_name, list_sets, set_root, sets_hint


@pytest.fixture
def repo(tmp_path, monkeypatch):
    """A scratch repository, so nothing is created in the real one."""
    monkeypatch.chdir(tmp_path)
    for name in ("default", "paintings", "not-a-set"):
        (tmp_path / "sets" / name).mkdir(parents=True)
    (tmp_path / "sets" / "default" / "images").mkdir()
    (tmp_path / "sets" / "paintings" / "images").mkdir()
    return tmp_path


def test_names_are_url_and_path_safe():
    for good in ("default", "paintings", "set2"):
        assert is_valid_name(good)
    # No separators or dots: a name goes straight into a URL and a path.
    for bad in ("", "../etc", "Sets", "with space", "a/b", ".hidden", "-lead"):
        assert not is_valid_name(bad)
    with pytest.raises(ValueError):
        set_root("../etc")


def test_list_sets_needs_an_images_folder(repo):
    # `not-a-set` is a directory under sets/ but has no images/, so it is not
    # offered as a typo suggestion.
    assert list_sets() == ["default", "paintings"]
    assert "default" in sets_hint()


def test_config_defaults_to_the_default_set(repo):
    cfg = Config()
    assert cfg.set_name == DEFAULT_SET
    assert cfg.data_root == Path("sets") / DEFAULT_SET
    assert cfg.image_folder == str(Path("sets") / DEFAULT_SET / "images")
    assert cfg.images_original == str(Path("sets") / DEFAULT_SET / "images_original")
    assert cfg.atlases == str(Path("sets") / DEFAULT_SET / "atlases")
    assert cfg.output.output_json == str(
        Path("sets") / DEFAULT_SET / "output" / "landscape_catalog_3d.json"
    )
    assert cfg.output.parallax_dots == str(
        Path("sets") / DEFAULT_SET / "output" / "parallax_dots.bin"
    )


def test_config_follows_the_set(repo):
    cfg = Config(set_name="paintings")
    assert cfg.image_folder.endswith("sets/paintings/images")
    assert cfg.output.parallax_json.endswith("sets/paintings/output/parallax.json")
    assert (repo / cfg.output.output_embeddings).is_dir()


def test_overrides_survive_and_reruns_are_idempotent(repo):
    cfg = Config(set_name="paintings", images_dir="/tmp/elsewhere", output_override="x.json")
    assert cfg.image_folder == "/tmp/elsewhere"
    assert cfg.output.output_json == "x.json"

    # dataclasses.replace re-runs __post_init__: the paths must not be prefixed
    # twice (this is what --fast / --set / --images-dir rely on).
    again = replace(cfg)
    assert again.image_folder == "/tmp/elsewhere"
    assert again.output.output_json == "x.json"
    assert again.data_root == Path("sets") / "paintings"
