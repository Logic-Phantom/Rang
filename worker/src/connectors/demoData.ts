// 로컬 데모 모드 전용 샘플(MorningBrief fixtures/*.digest.json 을 옮김). 운영 모드에서는 절대 쓰지 않는다.
// 날짜는 실행 시점의 오늘(KST)로 바꿔 넣는다. 화면 상단에 "데모 데이터" 표시가 붙는다.
export const DEMO_DIGESTS = {
  "jarvis": {
    "schema": "digest.v1",
    "service": "jarvis",
    "date": "2026-12-08",
    "generated_at": "2026-12-08T06:54:51+09:00",
    "status": "OK",
    "level": "watch",
    "headline": "8°~9° ☂️ 우산 챙기기",
    "lines": [
      "📰 동거 약혼남 살해 30대 여성 구속",
      "👕 코트·경량패딩 등 겨울 외투 + 니트"
    ],
    "metrics": [
      {
        "label": "최저",
        "value": 8,
        "unit": "°",
        "tone": "neutral"
      },
      {
        "label": "최고",
        "value": 9,
        "unit": "°",
        "tone": "neutral"
      },
      {
        "label": "강수확률",
        "value": 60,
        "unit": "%",
        "tone": "neutral"
      }
    ],
    "report_url": "https://jarvis-brief.pages.dev/",
    "report_path": "reports/2026/12/2026-12-08.json"
  },
  "fixedcost": {
    "schema": "digest.v1",
    "service": "fixedcost",
    "date": "2026-12-08",
    "generated_at": "2026-12-08T06:56:00+09:00",
    "status": "OK",
    "level": "action",
    "headline": "💳 7일 안에 2건 · 84만원",
    "lines": [
      "⏰ 내일 ChatGPT USD 20.00 결제(예상)",
      "⏰ 모레 Spotify 체험 종료"
    ],
    "metrics": [
      {
        "label": "이번 달 예상",
        "value": 438080,
        "unit": "원",
        "tone": "neutral"
      },
      {
        "label": "지난달 대비",
        "value": 14.414061479798375,
        "unit": "%",
        "tone": "up"
      },
      {
        "label": "7일 안 결제",
        "value": 2,
        "unit": "건",
        "tone": "neutral"
      },
      {
        "label": "7일 합계",
        "value": 840300,
        "unit": "원",
        "tone": "neutral"
      }
    ],
    "report_url": "https://fixedcost-radar.pages.dev/",
    "report_path": "reports/2026/12/2026-12-08.json.enc"
  },
  "chiply": {
    "schema": "digest.v1",
    "service": "chiply",
    "date": "2026-12-08",
    "generated_at": "2026-12-08T06:57:21+09:00",
    "status": "PARTIAL",
    "level": "watch",
    "headline": "美 위험회피 · 나스닥 -1.49% · S&P500 -1.02%",
    "lines": [
      "반도체 SOX -3.96% (나스닥 대비 -2.47%p)",
      "◆ 일정 미국 12/09(시각 미확인) FOMC 결과 발표"
    ],
    "metrics": [
      {
        "label": "나스닥",
        "value": -1.49,
        "unit": "%",
        "tone": "down"
      },
      {
        "label": "S&P500",
        "value": -1.02,
        "unit": "%",
        "tone": "down"
      },
      {
        "label": "SOX",
        "value": -3.96,
        "unit": "%",
        "tone": "down"
      },
      {
        "label": "SOX−나스닥",
        "value": -2.47,
        "unit": "%p",
        "tone": "down"
      }
    ],
    "report_url": "https://chiply-brief.pages.dev/",
    "report_path": "reports/2026/12/2026-12-08.json"
  },
  "cheongyak": {
    "schema": "digest.v1",
    "service": "cheongyak",
    "date": "2026-12-08",
    "generated_at": "2026-12-08T06:56:11+09:00",
    "status": "OK",
    "level": "info",
    "headline": "청약 접수중 0 · 예정 1",
    "lines": [
      "서초 롯데캐슬 아트팰리스 접수 12/14~12/17 D-6"
    ],
    "metrics": [
      {
        "label": "접수중",
        "value": 0,
        "unit": "건",
        "tone": "neutral"
      },
      {
        "label": "예정",
        "value": 1,
        "unit": "건",
        "tone": "neutral"
      },
      {
        "label": "마감임박",
        "value": 0,
        "unit": "건",
        "tone": "neutral"
      },
      {
        "label": "신규",
        "value": 0,
        "unit": "건",
        "tone": "neutral"
      },
      {
        "label": "정정",
        "value": 0,
        "unit": "건",
        "tone": "neutral"
      }
    ],
    "report_url": "https://cheongyak-brief.pages.dev/",
    "report_path": "reports/2026/12/2026-12-08.json"
  }
} as const;

export const DEMO_FIXEDCOST_REPORT = {
  "summary": {
    "this_month": "2026-12",
    "actual_this_month": "153780",
    "expected_remaining": "284300",
    "projected_month": "438080",
    "projected_by_category": {
      "SUBSCRIPTION": "47300",
      "TELECOM": "55000",
      "HOUSING": "182000"
    },
    "previous_month_total": "382890",
    "change_pct": 14.414061479798375,
    "monthly_fixed_estimate": "309190",
    "subscription_count": 5,
    "week_count": 2,
    "week_total": "840300",
    "action_count": 5,
    "card_due_total": "812300",
    "records": 49
  },
  "upcoming": [
    {
      "day": "2026-12-09",
      "name": "ChatGPT",
      "category": "SUBSCRIPTION",
      "amount": "20.00",
      "currency": "USD",
      "basis": "PREDICTED",
      "kind": "SUBSCRIPTION_RENEWAL",
      "source": "pattern"
    },
    {
      "day": "2026-12-10",
      "name": "Spotify",
      "category": "SUBSCRIPTION",
      "amount": null,
      "currency": "KRW",
      "basis": "ACTUAL",
      "kind": "TRIAL_END",
      "source": "gmail"
    },
    {
      "day": "2026-12-14",
      "name": "신한카드",
      "category": "CARD",
      "amount": "812300",
      "currency": "KRW",
      "basis": "ACTUAL",
      "kind": "CARD_DUE",
      "source": "gmail"
    },
    {
      "day": "2026-12-17",
      "name": "iCloud+",
      "category": "SUBSCRIPTION",
      "amount": "4400",
      "currency": "KRW",
      "basis": "USER_ENTERED",
      "kind": "SUBSCRIPTION_RENEWAL",
      "source": "registry"
    },
    {
      "day": "2026-12-21",
      "name": "YouTube Premium",
      "category": "SUBSCRIPTION",
      "amount": "14900",
      "currency": "KRW",
      "basis": "PREDICTED",
      "kind": "SUBSCRIPTION_RENEWAL",
      "source": "pattern"
    },
    {
      "day": "2026-12-21",
      "name": "휴대폰 요금",
      "category": "TELECOM",
      "amount": "55000",
      "currency": "KRW",
      "basis": "USER_ENTERED",
      "kind": "BILL_DUE",
      "source": "registry"
    },
    {
      "day": "2026-12-25",
      "name": "아파트 관리비",
      "category": "HOUSING",
      "amount": "182000",
      "currency": "KRW",
      "basis": "USER_ENTERED",
      "kind": "BILL_DUE",
      "source": "registry"
    },
    {
      "day": "2026-12-25",
      "name": "한국전력 전기요금",
      "category": "ELECTRICITY",
      "amount": "79800",
      "currency": "KRW",
      "basis": "ACTUAL",
      "kind": "BILL_DUE",
      "source": "naver"
    },
    {
      "day": "2026-12-28",
      "name": "서울도시가스",
      "category": "GAS",
      "amount": "41200",
      "currency": "KRW",
      "basis": "ACTUAL",
      "kind": "BILL_DUE",
      "source": "naver"
    },
    {
      "day": "2027-01-03",
      "name": "넷플릭스",
      "category": "SUBSCRIPTION",
      "amount": "13500",
      "currency": "KRW",
      "basis": "USER_ENTERED",
      "kind": "SUBSCRIPTION_RENEWAL",
      "source": "registry"
    },
    {
      "day": "2027-01-03",
      "name": "쿠팡 와우",
      "category": "SUBSCRIPTION",
      "amount": "7890",
      "currency": "KRW",
      "basis": "PREDICTED",
      "kind": "SUBSCRIPTION_RENEWAL",
      "source": "pattern"
    }
  ]
} as const;
