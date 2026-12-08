"""엔진 지적을 답글로 달기 전에 거른다: 붙여 써도 되는 보조 용언 띄어쓰기는 빼고, 남은 지적은 Jev 에 맞는지 묻는다.
Jev 에는 엔진이 지적한 메시지 글만 간다(지적이 없으면 보내지 않는다)."""
import json
import logging
import re
import urllib.request

log = logging.getLogger("spellcheck-local")

JEV_URL = "https://api.typesafe.ai/v1/systemone"
JEV_MODEL = "jev-latest"
JEV_TIMEOUT = 5.0  # 보통 0.2초. 넘으면 엔진 결과대로 답글
DEFAULT_MIN = 0.7  # 시험(scratchpad/jev_gate): 보류 500 오탐 14.4%→2.4%, 벤치 탐지 76%→62%

# '-아/-어 + 보조 용언'(제47항)만 뺀다. 품사를 모르니 앞말은 -아/-어 로 끝나는 꼴, 뒷말은 보조 용언 활용형으로 좁힌다.
# 조사(에·가·와·서·게)·명사(회사)로 끝나는 앞말과 가다·오다·내다(가장·오늘·내일과 겹침)는 일부러 뺐다
_A_EO = set("아어여해워돼봐줘려쳐져혀겨셔써펴꺼떠러")
_AUX = re.compile(r"(보|봐|봤|봅|볼|본|주|줘|줬|줄|준|줍|드리|드려|드렸|드릴|드린|드립|버리|버려|버렸|버릴|버린|두|둬|뒀|둘|둔|놓|놔|놨|싶|있)")


def _gaps(s: str) -> set[int]:
    """공백 뺀 글에서 앞에 공백이 있던 글자 위치들."""
    gaps, k = set(), 0
    for c in s:
        if c.isspace():
            gaps.add(k)
        else:
            k += 1
    return gaps


def aux_spacing(wrong: str, fixed: str) -> bool:
    """공백만 더한 지적이고, 더한 공백이 모두 '-아/-어 + 보조 용언' 사이면 True (한글 맞춤법 제47항: 붙여 써도 됨)."""
    bare = "".join(wrong.split())
    if bare != "".join(fixed.split()) or _gaps(wrong) - _gaps(fixed):
        return False
    added = _gaps(fixed) - _gaps(wrong)
    return bool(added) and all(0 < k < len(bare) and bare[k - 1] in _A_EO and _AUX.match(bare, k) for k in added)


GUIDE = {
    "task": "한국어 맞춤법·띄어쓰기 검사기가 `message` 에서 한 곳을 고치라고 했다. 이 지적이 표준어 규정·한글 맞춤법·띄어쓰기 규정상 실제 오류를 바로잡는 것인지 판단한다.",
    "오류가 아닌 경우(지적이 틀림)": [
        "원문도 규정상 맞는 표기인데 다른 표현·어순·문체로 바꿔 쓴 것",
        "구어체·채팅체 말투(~요, ~죠, 반말, 줄임 어미, 2인칭 '니' 등)를 문어체로 바꾸는 것",
        "고유명사·인명·지명·제품명·외래어·영문·숫자 표기를 바꾸는 것",
        "의미가 달라지는 교정(다른 단어로 바꿔 문장 뜻이 변함)",
        "규정상 붙여 써도 되고 띄어 써도 되는 것(보조 용언, 전문 용어 등)을 한쪽으로 고치는 것",
    ],
    "오류인 경우(지적이 맞음)": [
        "철자가 틀린 단어(오타 포함)를 바르게 고치는 것",
        "문맥상 다른 단어를 잘못 쓴 것(결제/결재, 로서/로써, 안/않, 되/돼 등 혼동어)을 바로잡는 것",
        "띄어쓰기 규정을 어긴 곳(조사를 띄움, 의존 명사를 붙임 등)을 바로잡는 것",
    ],
}
CRITERIA = {"true": "원문이 규정상 틀렸고, 이 교정으로 바르게 된다",
            "false": "원문도 규정상 맞거나, 이 교정이 바꿔 쓰기·말투 변경·뜻 변경이다"}


def request_body(sentence: str, fixes: list[tuple[str, str]]) -> dict:
    questions = {f"q{i}": {"type": "noul", "criteria": CRITERIA,
                           "instructions": {**GUIDE, "question": f"`message` 에서 '{w}' 를 '{f}' 로 고치라는 지적이 맞는가?"}}
                 for i, (w, f) in enumerate(fixes)}
    return {"model": JEV_MODEL, "state": {"message": sentence}, "questions": questions}


def http_post(body: dict, key: str, timeout: float) -> dict:
    req = urllib.request.Request(JEV_URL, json.dumps(body).encode(),
                                 {"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def make_gate(env, post=http_post):
    """(문장, 지적) → 남길 지적. TYPESAFE_API_KEY 가 없으면 None(Jev 확인 끔)."""
    key = env.get("TYPESAFE_API_KEY")
    if not key:
        log.warning("TYPESAFE_API_KEY 가 없어 Jev 확인 없이 엔진 결과대로 답글을 단다")
        return None
    minimum = float(env.get("JEV_MIN", DEFAULT_MIN))

    def gate(sentence: str, fixes: list[tuple[str, str]]) -> list[tuple[str, str]]:
        if not fixes:
            return fixes
        try:
            answers = post(request_body(sentence, fixes), key, JEV_TIMEOUT)["answers"]
            probs = [float(answers[f"q{i}"]["noul"]) for i in range(len(fixes))]
        except Exception:  # 네트워크·시간 초과·응답 형식 오류: 지금처럼 엔진 결과대로
            log.exception("Jev 확인 실패, 엔진 결과대로 답글")
            return fixes
        return [f for f, p in zip(fixes, probs) if p >= minimum]

    return gate
