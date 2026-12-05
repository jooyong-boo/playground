import glob
import sys

import onnxruntime as ort
from ApplicationServices import AXUIElementCreateSystemWide

from bench.engines import ENCODER_GLOB, hunspell_check


def test_runtime_ready():
    """[task:spell-alarm-phase1:T-01] Python 3.12에서 AX 호출, onnxruntime 세션, hunspell 판정이 모두 된다."""
    assert sys.version_info[:2] == (3, 12)
    assert AXUIElementCreateSystemWide() is not None
    encoder = glob.glob(ENCODER_GLOB)[0]
    assert ort.InferenceSession(encoder).get_inputs()[0].name == "input_ids"
    assert hunspell_check("맞춤뻡이") is True
