#!/usr/bin/env bash
# No publisher, real Drive, OAuth or user data. A release check uses the public lock screens only.
set -euo pipefail
cd "$(dirname "$0")"
case "$(git log -1 --format=%s)" in
  "Check public Yeomyeong model"* )
    printf '{"private":true}\n' > package.json
    npm install --no-audit --no-fund --ignore-scripts --no-save playwright@1.58.2
    exec node live.mjs "$(git log -1 --format=%s | cut -d" " -f5)" ;;
esac
if [ "$(git log -1 --format=%s)" = "Check public Yeomyeong lock screens and production CORS" ]; then
  printf '{"private":true}\n' > package.json
  npm install --no-audit --no-fund --ignore-scripts --no-save playwright@1.58.2
  exec node public-check.mjs
fi
node team/run.mjs test --source="$GITHUB_WORKSPACE"

python3 -m venv .venv
.venv/bin/pip --disable-pip-version-check install -q 'onnx==1.18.0'
zoo='https://media.githubusercontent.com/media/opencv/opencv_zoo/48b10fa505aeb51fbd127fc60a5c660040e823b7/models'
download_model() {
  local dir="$1" name="$2" out="$3"
  curl -fsSL --retry 2 --max-time 90 "$zoo/$dir/$name.onnx" -o "fixtures/$out.orig" ||
    curl -fsSL --retry 2 --max-time 90 "https://huggingface.co/opencv/$dir/resolve/main/$name.onnx" -o "fixtures/$out.orig"
}
download_model face_detection_yunet face_detection_yunet_2023mar det
download_model face_recognition_sface face_recognition_sface_2021dec rec
.venv/bin/python models.py
printf '{"private":true}\n' > package.json
npm install --no-audit --no-fund --ignore-scripts --no-save playwright@1.58.2 onnxruntime-web@1.22.0
cp node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm fixtures/wasm
echo '71aef04959c5c1b6de461b6538e2058e306610034a85aad2742d0c7fd4533fe4  fixtures/wasm' | sha256sum --check
printf 'YMMODEL1' > fixtures/models.bin
cat fixtures/wasm fixtures/det fixtures/rec >> fixtures/models.bin
python3 - <<'PY'
import json, hashlib, pathlib, subprocess
folder = pathlib.Path('fixtures')
for item in json.loads((folder / 'photos.json').read_text()):
    assert item['file'] in {'a.jpg','b.jpg','c.jpg','d.jpg','e.png'}
    assert item['raw'].startswith('https://raw.githubusercontent.com/ageitgey/face_recognition/')
    data = subprocess.check_output(['curl', '-fsS', '--retry', '2', '--max-time', '40', item['raw']])
    assert len(data)==item['bytes'] and hashlib.sha256(data).hexdigest()==item['sha256']
    (folder / item['file']).write_bytes(data)
    print('Public fixture verified', item['file'], len(data))
PY
node edge/prepare.mjs
node one/build.mjs
node one/check.mjs
node --test team/tests/flow.test.mjs
# Each process provisions its own ephemeral DB, ports and Chrome contexts.
out=$(mktemp)
trap 'rm -f "$out"' EXIT
node edge-runner.mjs >"$out" 2>&1 &
regression=$!
echo '== Improvement inbox in Google Chrome =='
node edge-runner.mjs --inbox || { kill "$regression" 2>/dev/null || true; exit 1; }
echo '== Existing Chrome regression suite in a new lab =='
result=0
wait "$regression" || result=$?
cat "$out"
exit "$result"
