# MorningBrief 연동안 (2026-12-15 병합·적용됨)

> 규칙: MorningBrief의 기존 동작(대시보드·카톡 발송·state 커밋)은 바꾸지 않는다. 새 브랜치에서 **내보내기 한 단계만 추가**하고 사용자 승인 후 병합한다.

## 목적
랭이 아침 브리핑 데이터(자비스·고정비·칩플리·청약)를 읽되, 기존 대시보드 암호문이나 허브 키를 공유하지 않는다. 랭 전용 키로 암호화한 파일 하나만 `state` 브랜치에 추가로 쓴다.

## 파일
- 위치: `state` 브랜치 `rang/latest.json.enc` (매 실행 덮어쓰기)
- 형식: `v1.{iv base64}.{ciphertext+tag base64}`
- 암호: AES-256-GCM, IV 12바이트 무작위, AAD `rang-export`
- 키: GitHub Actions 비밀 `RANG_SHARE_KEY`(32바이트 base64). 랭 Worker에도 같은 이름으로 등록.

## 평문 스키마
```json
{
  "schema": "rang-export.v1",
  "generated_at": "2026-12-15T07:03:00+09:00",
  "services": [
    {
      "key": "jarvis | fixedcost | chiply | cheongyak",
      "name": "자비스",
      "state": "ok | partial | late | error | auth",
      "digest": { "date": "2026-12-15", "headline": "…", "lines": ["…"], "metrics": [{ "label": "…", "value": 0, "unit": "…" }], "level": "…", "report_url": "…" },
      "report": { "…": "고정비처럼 허브가 아는 보고서만, 선택" },
      "fetched_at": "ISO"
    }
  ]
}
```
`digest.date`가 오늘(KST)이 아니면 랭은 그 서비스를 "확인 필요"로 답한다. 어제 값을 오늘처럼 말하지 않기 위해서다.

## 추가 코드안: `src/morningbrief/rang_export.py`
```python
"""랭(Rang) 전용 암호화 내보내기. 기존 산출물과 별개이며 실패해도 브리핑은 계속한다."""
from __future__ import annotations

import base64, json, os
from datetime import datetime
from pathlib import Path
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

AAD = b"rang-export"

def encrypt(plain: str, key_b64: str) -> str:
    key = base64.b64decode(key_b64)
    if len(key) != 32:
        raise ValueError("RANG_SHARE_KEY는 32바이트여야 한다")
    iv = os.urandom(12)
    ct = AESGCM(key).encrypt(iv, plain.encode("utf-8"), AAD)
    return "v1." + base64.b64encode(iv).decode() + "." + base64.b64encode(ct).decode()

def build(results: dict, now: datetime) -> dict:
    return {
        "schema": "rang-export.v1",
        "generated_at": now.isoformat(),
        "services": [
            {
                "key": r.key, "name": r.name, "state": r.state,
                "digest": r.digest if r.fresh else None,
                "report": r.report if (r.fresh and r.report_known) else None,
                "fetched_at": r.fetched_at.isoformat() if r.fetched_at else None,
            }
            for r in results.values()
        ],
    }

def write(state_dir: Path, results: dict, now: datetime) -> bool:
    key = os.environ.get("RANG_SHARE_KEY")
    if not key:
        return False  # 키가 없으면 조용히 건너뛴다(기존 동작 영향 없음)
    payload = encrypt(json.dumps(build(results, now), ensure_ascii=False), key)
    out = state_dir / "rang" / "latest.json.enc"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(payload, encoding="ascii")
    return True
```
- `pipeline.run()`에서 state 커밋(`StateRepo.persist`) **직전**에 `rang_export.write(...)`를 try/except로 감싸 호출한다(실패는 로그만).
- `daily.yml`의 "브리핑 실행" 단계 env에 `RANG_SHARE_KEY: ${{ secrets.RANG_SHARE_KEY }}` 한 줄 추가.
- 개인 원문(카톡 토큰, 원본 메모 등)은 넣지 않는다. digest·report만.

## 랭 쪽 읽기
- `RANG_READ_TOKEN`: MorningBrief 저장소 하나, Contents **읽기 전용** fine-grained 토큰.
- `GET /repos/{MORNINGBRIEF_REPO}/contents/{MORNINGBRIEF_PATH}?ref=state` (raw) → `decryptShared()`.

## 테스트 (MorningBrief 쪽에 추가)
- 왕복: Python으로 암호화 → 랭 `decryptShared`로 복호화(같은 형식·AAD) 픽스처 1건
- 키 없음 → 파일 안 씀, 파이프라인 결과 동일
- 오늘 아닌 digest → `null`
