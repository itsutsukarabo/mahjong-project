// 学習のセッションが足す value_outlook.vs_chosen_pt（選んだ手との想定ポイントの差。2026-12-12）の仮の値を入れた注釈の写しを作る。
// 本物の欄ができるまでのテスト用（今までの「仮の値の写し」と同じやり方）。値は「その候補の change_pt − 選んだ手の change_pt」を
// 小数 1 桁にしたもの（選んだ手は 0）。画面はこの値を並べるだけで、引き算はしない（STREAM_UI §3.2）。欄がもうある行はそのまま
const NL = String.fromCharCode(10);

interface MockCand {
  action: string;
  value_outlook?: { change_pt?: number; vs_chosen_pt?: number };
}

export function withMockVsChosen(text: string): string {
  return (
    text
      .trim()
      .split(NL)
      .map((l) => {
        const r = JSON.parse(l) as { decision?: string; predict?: { candidates?: MockCand[] } };
        const cs = r.predict?.candidates;
        const ch = cs?.find((c) => c.action === r.decision)?.value_outlook?.change_pt;
        if (!cs || typeof ch !== "number") return l;
        for (const c of cs) {
          const vo = c.value_outlook;
          if (vo && typeof vo.change_pt === "number" && typeof vo.vs_chosen_pt !== "number") vo.vs_chosen_pt = Math.round((vo.change_pt - ch) * 10) / 10;
        }
        return JSON.stringify(r);
      })
      .join(NL) + NL
  );
}
