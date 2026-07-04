from __future__ import annotations

import json
import sys
from typing import Any

import docker

from swebench.harness.docker_build import build_instance_images
from swebench.harness.test_spec.test_spec import make_test_spec
from swebench.harness.utils import load_swebench_dataset


def _optional_string(value: str) -> str | None:
    text = str(value or "").strip()
    if not text or text.lower() in {"none", "null"}:
        return None
    return text


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if len(args) != 6:
        print(
            "usage: warm_instance_image.py <dataset_name> <split> <instance_id> "
            "<namespace|none> <instance_image_tag> <env_image_tag>",
            file=sys.stderr,
        )
        return 2

    dataset_name, split, instance_id, namespace_text, instance_image_tag, env_image_tag = args
    namespace = _optional_string(namespace_text)

    dataset = load_swebench_dataset(dataset_name, split, [instance_id])
    if len(dataset) != 1:
        print(
            f"Expected exactly one SWE-bench instance for {instance_id}, got {len(dataset)}.",
            file=sys.stderr,
        )
        return 3

    client = docker.from_env()
    build_instance_images(
      client,
      dataset,
      force_rebuild=False,
      max_workers=1,
      namespace=namespace,
      tag=instance_image_tag,
      env_image_tag=env_image_tag,
    )
    test_spec = make_test_spec(
        dataset[0],
        namespace=namespace,
        instance_image_tag=instance_image_tag,
        env_image_tag=env_image_tag,
    )
    client.images.get(test_spec.instance_image_key)
    print(json.dumps({
        "instance_id": instance_id,
        "instance_image_key": test_spec.instance_image_key,
        "namespace": namespace,
    }))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
