"""Build the two hash-pinned app models from public OpenCV ONNX files."""
from hashlib import sha256
from pathlib import Path
import onnx

FIXTURES = Path(__file__).resolve().parent / "fixtures"
SPECS = {
    "det": (
        232589, "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
        229746, "566a603a395711c0f0c2449040334ae6e41eb774ad24c72bc1d1688d69501fa7",
    ),
    "rec": (
        38696353, "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79",
        38688787, "ae6a6ac44d2bdc87924e75fb23d8212430dd24f037f5e035c21deff99afc8b61",
    ),
}


def verify(label, content, size, expected):
    digest = sha256(content).hexdigest()
    if len(content) != size or digest != expected:
        raise ValueError(f"{label}: got {len(content)} bytes, SHA-256 {digest}, expected {size} bytes, {expected}")


def convert(name):
    n, original, target_size, target_hash = SPECS[name]
    data = (FIXTURES / f"{name}.orig").read_bytes()
    verify(f"{name}.orig", data, n, original)
    model = onnx.load_model_from_string(data)
    graph = model.graph
    graph.ClearField("value_info")
    weights = {t.name for t in graph.initializer}
    for i in reversed(range(len(graph.input))):
        if graph.input[i].name in weights:
            del graph.input[i]
    if len(graph.input) != 1:
        raise ValueError(f"{name}: unexpected number of image inputs")
    if name == "det":
        dims = graph.input[0].type.tensor_type.shape.dim
        dims[2].dim_param = "height"
        dims[3].dim_param = "width"
        for output in graph.output:
            stride = output.name.rsplit("_", 1)[-1]
            if stride not in {"8", "16", "32"}:
                raise ValueError(f"Unexpected detector output {output.name}")
            output.type.tensor_type.shape.dim[1].dim_param = f"tiles_{stride}"
    else:
        # SFace uses a fixed one-image batch in the app.
        graph.input[0].type.tensor_type.shape.dim[0].dim_value = 1
        graph.output[0].type.tensor_type.shape.dim[0].dim_value = 1
    model.ir_version = 6
    result = model.SerializeToString()
    verify(name, result, target_size, target_hash)
    return result


if __name__ == "__main__":
    outputs = {name: convert(name) for name in SPECS}
    for name, data in outputs.items():
        (FIXTURES / name).write_bytes(data)
        print(name, len(data), sha256(data).hexdigest())
