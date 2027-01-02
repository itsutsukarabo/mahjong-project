//! 牌譜の再生：イベントを1つずつ当てて、各時点の卓の状態（[`TableView`]）を作る。牌譜再生画面（`web/`）は
//! これを WASM（`crates/mj-wasm`）経由で受け取って描くだけにする（画面側にルールの処理を書かない。原則1）。
//!
//! - 和了判定・点数計算・合法手の判定はしない。牌譜に書かれたこと（ツモ・打牌・鳴き・点数）をそのまま積み上げる
//! - 全情報版なら全員の手牌が分かる。公開情報版・席視点版では見えない牌は `?` のまま数だけ合わせる
//! - ツモ山の残りは、ルールの牌の枚数・王牌の枚数とツモの回数から数える（LOG_FORMAT §4.2）
//! - 局の区切りは `kyoku_idx` で行い、`event_idx` の連番を確かめる（行の並びに頼らない。CLAUDE.md）

use crate::schema::{self, Body, LogEvent, Meld};
use mj_core::rules::Rules;
use mj_core::tile::Tile;
use mj_core::wall_layout::WallTracker;
use serde::Serialize;
use std::collections::BTreeMap;

#[cfg(feature = "ts")]
use ts_rs::TS;

/// 河の1枚
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct RiverTile {
    pub pai: String,
    pub tsumogiri: bool,
    /// 立直の宣言牌
    pub riichi: bool,
    /// 鳴かれた牌（チー・ポン・大明槓、ロンされた牌は `ron`）
    pub called: bool,
    /// ロンされた牌
    pub ron: bool,
    /// フィーバーのツモ和了（局が続く和了、`hora.continues`）の後にツモ切りした和了牌（白ポッチで和了したら白ポッチ）。
    /// 立っている牌だけに `true` があり、ほかの牌には欄がない（天鳳三麻などの卓の状態は変わらない。2026-12-18）
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub tsumo_hora: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct SeatView {
    pub seat: u8,
    pub name: String,
    /// 自風（`E` `S` `W` `N`）
    pub wind: String,
    pub score: i32,
    /// 門前の手牌（整列済み。ツモった牌は `drawn` に分けて持つ。見えない牌は `?`）
    pub hand: Vec<String>,
    pub drawn: Option<String>,
    pub river: Vec<RiverTile>,
    pub melds: Vec<Meld>,
    pub kita: Vec<String>,
    pub riichi: bool,
    /// その席のフィーバー。フィーバーのあるルールの卓には必ずあり、入っていなければ `null`（GAME_UI §10.1.6）。ほかのルールの卓には欄がない
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub fever: Option<Option<SeatFever>>,
    /// この局でその席が「フィーバーリーチ」を宣言した（`reach.fever`）。宣言した行の卓から局の終わりまで。フィーバーのあるルールの卓には必ずあり、
    /// 宣言していなければ `null`。フィーバーに入ったかは `fever`（宣言牌がロンされたら、こちらだけが残る）
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub fever_reach: Option<Option<schema::FeverStart>>,
    /// 今その席はツモ切りしかできない（ほかの人のフィーバー中）。フィーバーのあるルールの卓には必ずある
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub tsumogiri_only: Option<bool>,
    /// 手を表にしている（フィーバーの人が和了して局が続いた後。和了の行で `hand` が本当の牌になり、局の終わりまで続く）。
    /// フィーバーのあるルールの卓には必ずある（2026-12-18）
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub hand_open: Option<bool>,
}

/// 席のフィーバー（`SeatView.fever`）
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct SeatFever {
    /// ダブルフィーバー
    pub double: bool,
    /// このフィーバーでの和了の数
    pub wins: u32,
    /// このフィーバーでの和了の点（`hora.points`）の合計
    pub points: i32,
}

/// 局の結果（和了・流局）
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct ResultView {
    pub horas: Vec<schema::Hora>,
    pub ryukyoku: Option<schema::Ryukyoku>,
}

/// ある時点（`event_idx` のイベントを当てた直後）の卓
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct TableView {
    pub kyoku_idx: i32,
    pub event_idx: u32,
    /// このイベントの種類と行動した席
    pub event_type: String,
    pub actor: Option<u8>,
    pub bakaze: String,
    pub kyoku: u8,
    pub honba: u32,
    pub kyotaku: u32,
    pub oya: u8,
    pub dora_indicators: Vec<String>,
    /// 通常のツモの残り
    pub live_remaining: u32,
    /// 巡目（親から数えた、通常のツモの周回。1 始まり）
    pub junme: u32,
    pub seats: Vec<SeatView>,
    pub result: Option<ResultView>,
    /// この局のここまでの和了（起きた順）。フィーバーは和了の後も局が続き、流局で終わることもあるので、`result` とは別に積む。
    /// フィーバーのあるルール（`rules.fever` に発動の条件がある）の卓にだけ、必ずある（和了が 0 回でも空の列）。画面は欄の有無でフィーバーの卓かを見分ける（GAME_UI §10.1.6）
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub horas_in_kyoku: Option<Vec<schema::Hora>>,
    /// 局の終わりのレーキ（席ごとの引いた点、`kyoku_end.rake`）。`kyoku_end` の後の卓にだけある。フィーバーの卓では 0 でも必ずある。`seats` の点は引いた後
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub rake: Option<Vec<i32>>,
    /// 局の終わりの祝儀（`kyoku_end.chips`：席ごとの枚数の移動と内訳、LOG_FORMAT §4.5）。祝儀のあるルール（`rules.chips.enabled`）の
    /// `kyoku_end` の後の卓にだけある（動きが 0 でもある）。祝儀のないルールの卓の JSON は、足す前と 1 バイトも同じ（オーナー 2026-12-28）
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub chips: Option<schema::Chips>,
}

/// 局の見出し（局の一覧）
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct KyokuSummary {
    pub kyoku_idx: i32,
    pub bakaze: String,
    pub kyoku: u8,
    pub honba: u32,
    /// `hora` / 流局の種類 / 途中までの牌譜なら `unfinished`
    pub end: String,
    pub events: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct ReplayMeta {
    pub game_id: String,
    pub visibility: String,
    pub num_players: u8,
    pub players: Vec<String>,
    pub kyokus: Vec<KyokuSummary>,
    pub game_end: Option<schema::GameEnd>,
}

/// 型で読んだ牌譜（局ごとに分けたもの）
pub struct Replay {
    start: schema::GameStart,
    game_id: String,
    rules: Rules,
    kyokus: BTreeMap<i32, Vec<LogEvent>>,
    end: Option<schema::GameEnd>,
}

const WINDS: [&str; 4] = ["E", "S", "W", "N"];

fn sort_tiles(v: &mut [String]) {
    v.sort_by_key(|s| match s.parse::<Tile>() {
        Ok(t) => (0, Some(t)),
        Err(_) => (1, None),
    });
}

/// 席がフィーバーに入る（`reach_accepted.fever`、抜きが通った `kita.fever`）。ほかの席は局の終わりまでツモ切りだけ（LOG_FORMAT §4.7）。
/// もうフィーバーの人なら、ダブルに上がる（`kita.fever`、v0.9）
fn start_fever(seats: &mut [SeatView], actor: u8, f: &schema::FeverStart) {
    if let Some(Some(now)) = seats[usize::from(actor)].fever.as_mut() {
        now.double |= f.double;
        return;
    }
    for s in seats.iter_mut() {
        s.tsumogiri_only = Some(s.seat != actor);
    }
    seats[usize::from(actor)].fever = Some(Some(SeatFever {
        double: f.double,
        wins: 0,
        points: 0,
    }));
}

/// 手牌から1枚除く（なければ `?` を1枚除く。見えない手）
fn take(hand: &mut Vec<String>, pai: &str) -> Result<(), String> {
    if let Some(i) = hand.iter().position(|x| x == pai) {
        hand.remove(i);
        return Ok(());
    }
    if let Some(i) = hand.iter().position(|x| x == "?") {
        hand.remove(i);
        return Ok(());
    }
    Err(format!("{pai} is not in the hand {hand:?}"))
}

impl Replay {
    pub fn from_jsonl(text: &str) -> Result<Self, String> {
        Self::from_events(schema::parse_events(text)?)
    }

    pub fn from_events(events: Vec<LogEvent>) -> Result<Self, String> {
        let first = events.first().ok_or("empty log")?;
        let Body::GameStart(start) = &first.body else {
            return Err("the first event is not game_start".into());
        };
        let start = start.clone();
        let rules = crate::start_rules(Some(&start.format_version), &start.rules)
            .map_err(|e| e.to_string())?;
        let game_id = first.game_id.clone();
        let mut kyokus: BTreeMap<i32, Vec<LogEvent>> = BTreeMap::new();
        let mut end = None;
        for e in events {
            if e.game_id != game_id {
                return Err(format!("game_id {} differs from {game_id}", e.game_id));
            }
            if e.kyoku_idx < 0 {
                if let Body::GameEnd(g) = &e.body {
                    end = Some(g.clone());
                }
                continue;
            }
            kyokus.entry(e.kyoku_idx).or_default().push(e);
        }
        for (k, v) in &kyokus {
            for (i, e) in v.iter().enumerate() {
                if e.event_idx as usize != i {
                    return Err(format!(
                        "kyoku {k}: event_idx {} at position {i}",
                        e.event_idx
                    ));
                }
            }
            if !matches!(v[0].body, Body::KyokuStart(_)) {
                return Err(format!("kyoku {k} does not start with kyoku_start"));
            }
        }
        Ok(Self {
            start,
            game_id,
            rules,
            kyokus,
            end,
        })
    }

    pub fn num_players(&self) -> u8 {
        self.rules.table.num_players
    }

    pub fn meta(&self) -> ReplayMeta {
        let kyokus = self
            .kyokus
            .iter()
            .map(|(&k, v)| {
                let Body::KyokuStart(ks) = &v[0].body else {
                    unreachable!("checked")
                };
                let end = v
                    .iter()
                    .find_map(|e| match &e.body {
                        Body::Hora(_) => Some("hora".to_string()),
                        Body::Ryukyoku(r) => Some(r.reason.clone()),
                        _ => None,
                    })
                    .unwrap_or_else(|| "unfinished".into());
                KyokuSummary {
                    kyoku_idx: k,
                    bakaze: ks.bakaze.clone(),
                    kyoku: ks.kyoku,
                    honba: ks.honba,
                    end,
                    events: v.len() as u32,
                }
            })
            .collect();
        ReplayMeta {
            game_id: self.game_id.clone(),
            visibility: self.start.visibility.clone(),
            num_players: self.num_players(),
            players: self.start.players.iter().map(|p| p.name.clone()).collect(),
            kyokus,
            game_end: self.end.clone(),
        }
    }

    /// 1局の、各イベントを当てた直後の卓（`event_idx` の順）
    pub fn kyoku_states(&self, kyoku_idx: i32) -> Result<Vec<TableView>, String> {
        let events = self
            .kyokus
            .get(&kyoku_idx)
            .ok_or_else(|| format!("no kyoku {kyoku_idx}"))?;
        let n = usize::from(self.num_players());
        let Body::KyokuStart(ks) = &events[0].body else {
            unreachable!("checked")
        };
        // 通常のツモの残り。嶺上牌と槓で海底がどう動くかは山の形で違う（LOG_FORMAT §4.2.1）。数え方は mj-core の 1 か所だけ
        let mut wall = WallTracker::new(&self.rules);
        let wind_of = |s: usize| WINDS[(s + n - usize::from(ks.oya)) % n].to_string();
        let mut seats: Vec<SeatView> = (0..n)
            .map(|s| {
                let mut hand = ks.tehais.get(s).cloned().unwrap_or_default();
                sort_tiles(&mut hand);
                SeatView {
                    seat: s as u8,
                    name: self
                        .start
                        .players
                        .iter()
                        .find(|p| usize::from(p.seat) == s)
                        .map(|p| p.name.clone())
                        .unwrap_or_default(),
                    wind: wind_of(s),
                    score: ks.scores.get(s).copied().unwrap_or(0),
                    hand,
                    drawn: None,
                    river: Vec::new(),
                    melds: Vec::new(),
                    kita: Vec::new(),
                    riichi: false,
                    fever: self.rules.fever.enabled().then_some(None),
                    fever_reach: self.rules.fever.enabled().then_some(None),
                    tsumogiri_only: self.rules.fever.enabled().then_some(false),
                    hand_open: self.rules.fever.enabled().then_some(false),
                }
            })
            .collect();
        let mut dora = vec![ks.dora_indicator.clone()];
        let (mut honba, mut kyotaku) = (ks.honba, ks.kyotaku);
        let mut normal_draws = 0u32;
        let mut pending_riichi: Option<u8> = None;
        // 立直の後の抜きでの昇格（`kita.fever`）：抜きが通ったら（次の行が和了でなければ）入る
        let mut pending_kita_fever: Option<(u8, schema::FeverStart)> = None;
        // 局が続くツモ和了の和了者：次のその人のツモ切りに `tsumo_hora` を立てる
        let mut tsumo_hora_seat: Option<u8> = None;
        let mut last_discard: Option<(usize, usize)> = None;
        let mut result: Option<ResultView> = None;
        let mut horas_in_kyoku = self.rules.fever.enabled().then(Vec::new);
        let mut rake = None;
        let mut chips = None;
        let mut out = Vec::with_capacity(events.len());
        // ツモった牌を手に入れる（打牌・槓・北抜きの前）
        fn merge_drawn(s: &mut SeatView) {
            if let Some(d) = s.drawn.take() {
                s.hand.push(d);
                sort_tiles(&mut s.hand);
            }
        }
        for e in events {
            let ctx = |m: String| format!("kyoku {kyoku_idx} event {}: {m}", e.event_idx);
            let mut actor = None;
            // 和了の後も局が続いたら（フィーバー）、その和了の結果は次の動きで消える（積みは `horas_in_kyoku` に残る）。
            // 局が終わる和了・流局の後は `kyoku_end` だけなので、結果は残る
            if !matches!(
                e.body,
                Body::Hora(_) | Body::Ryukyoku(_) | Body::KyokuEnd(_)
            ) {
                result = None;
            }
            if matches!(e.body, Body::Ankan(_) | Body::Kakan(_) | Body::Daiminkan(_)) {
                wall.kan();
            }
            if let Some((a, f)) = pending_kita_fever.take()
                && !matches!(e.body, Body::Hora(_))
            {
                start_fever(&mut seats, a, &f);
            }
            match &e.body {
                Body::KyokuStart(_) => {}
                Body::Tsumo(t) => {
                    let s = &mut seats[usize::from(t.actor)];
                    merge_drawn(s);
                    s.drawn = Some(t.pai.clone());
                    let rinshan = t.rinshan == Some(true);
                    // 予告牌のツモは山から引かない（取り置いた時に数えた。スピードアップモードの卓だけ）
                    if t.yokoku != Some(true) {
                        wall.draw(rinshan);
                    }
                    if !rinshan {
                        normal_draws += 1;
                    }
                    actor = Some(t.actor);
                }
                Body::Yokoku(y) => {
                    // 予告牌を取り置いた（スピードアップモードの卓だけ）。`seen` ならツモった牌が手から外れる、そうでなければ山の次の牌
                    let s = &mut seats[usize::from(y.actor)];
                    if y.seen {
                        s.drawn = None;
                    } else {
                        wall.draw(false);
                    }
                    actor = Some(y.actor);
                }
                Body::Dahai(d) => {
                    let a = usize::from(d.actor);
                    let s = &mut seats[a];
                    if d.tsumogiri && s.drawn.is_some() {
                        s.drawn = None;
                    } else {
                        merge_drawn(s);
                        take(&mut s.hand, &d.pai).map_err(ctx)?;
                    }
                    let riichi = pending_riichi == Some(d.actor);
                    if riichi {
                        pending_riichi = None;
                    }
                    s.river.push(RiverTile {
                        pai: d.pai.clone(),
                        tsumogiri: d.tsumogiri,
                        riichi,
                        called: false,
                        ron: false,
                        tsumo_hora: (tsumo_hora_seat.take() == Some(d.actor)).then_some(true),
                    });
                    last_discard = Some((a, s.river.len() - 1));
                    actor = Some(d.actor);
                }
                Body::Reach(r) => {
                    pending_riichi = Some(r.actor);
                    if r.fever.is_some() {
                        seats[usize::from(r.actor)].fever_reach = Some(r.fever.clone());
                    }
                    actor = Some(r.actor);
                }
                Body::ReachAccepted(r) => {
                    seats[usize::from(r.actor)].riichi = true;
                    for (s, v) in seats.iter_mut().zip(&r.scores) {
                        s.score = *v;
                    }
                    kyotaku = r.kyotaku;
                    // フィーバーに入った：ほかの席は局の終わりまでツモ切りだけ（LOG_FORMAT §4.7）
                    if let Some(f) = &r.fever {
                        // 0.7 の牌譜には宣言の印がない：成り立った時に分かる
                        seats[usize::from(r.actor)].fever_reach = Some(Some(f.clone()));
                        start_fever(&mut seats, r.actor, f);
                    }
                    actor = Some(r.actor);
                }
                Body::Chi(c) | Body::Pon(c) | Body::Daiminkan(c) => {
                    let kind = match &e.body {
                        Body::Chi(_) => "chi",
                        Body::Pon(_) => "pon",
                        _ => "daiminkan",
                    };
                    if let Some(r) = seats[usize::from(c.target)].river.last_mut() {
                        r.called = true;
                    }
                    let s = &mut seats[usize::from(c.actor)];
                    for t in &c.consumed {
                        take(&mut s.hand, t).map_err(ctx)?;
                    }
                    s.melds.push(Meld {
                        kind: kind.into(),
                        pai: Some(c.pai.clone()),
                        consumed: c.consumed.clone(),
                        target: Some(c.target),
                    });
                    actor = Some(c.actor);
                }
                Body::Ankan(k) => {
                    let s = &mut seats[usize::from(k.actor)];
                    merge_drawn(s);
                    for t in &k.consumed {
                        take(&mut s.hand, t).map_err(ctx)?;
                    }
                    s.melds.push(Meld {
                        kind: "ankan".into(),
                        pai: None,
                        consumed: k.consumed.clone(),
                        target: None,
                    });
                    actor = Some(k.actor);
                }
                Body::Kakan(k) => {
                    let s = &mut seats[usize::from(k.actor)];
                    merge_drawn(s);
                    take(&mut s.hand, &k.pai).map_err(ctx)?;
                    // 元のポン（consumed は元のポンの3枚）を加槓に変える
                    let same = |m: &Meld| {
                        let mut a: Vec<String> =
                            m.consumed.iter().cloned().chain(m.pai.clone()).collect();
                        let mut b = k.consumed.clone();
                        sort_tiles(&mut a);
                        sort_tiles(&mut b);
                        m.kind == "pon" && a == b
                    };
                    let i = s
                        .melds
                        .iter()
                        .position(same)
                        .ok_or_else(|| ctx("kakan without the pon".into()))?;
                    s.melds[i].kind = "kakan".into();
                    s.melds[i].consumed.push(k.pai.clone());
                    actor = Some(k.actor);
                }
                Body::Kita(k) => {
                    let s = &mut seats[usize::from(k.actor)];
                    // ツモった牌を抜いた（D-146）：ツモった牌の方を除く（手を表にした後、見えないツモ `?` の代わりに手の同じ牌を除かない）
                    if k.tsumogiri == Some(true) && s.drawn.is_some() {
                        s.drawn = None;
                    } else {
                        merge_drawn(s);
                        take(&mut s.hand, &k.pai).map_err(ctx)?;
                    }
                    s.kita.push(k.pai.clone());
                    // 立直の後の抜きでの昇格（v0.9）：掛け声の印はこの行から。フィーバーに入るのは抜きが通った時
                    if let Some(f) = &k.fever {
                        s.fever_reach = Some(Some(f.clone()));
                        pending_kita_fever = Some((k.actor, f.clone()));
                    }
                    actor = Some(k.actor);
                }
                Body::Dora(d) => dora.push(d.dora_indicator.clone()),
                Body::Hora(h) => {
                    if h.actor != h.target
                        && let Some((a, i)) = last_discard
                        && a == usize::from(h.target)
                    {
                        seats[a].river[i].ron = true;
                    }
                    // 和了の手は牌譜の hand に書かれている（見えない手もここで分かる）
                    let s = &mut seats[usize::from(h.actor)];
                    s.hand = h.hand.tehai.clone();
                    sort_tiles(&mut s.hand);
                    // 局が続く和了（フィーバー）：手を表にし、ツモ和了ならこの後のツモ切りが和了牌
                    if h.continues == Some(true) {
                        s.hand_open = Some(true);
                        if h.actor == h.target {
                            tsumo_hora_seat = Some(h.actor);
                        }
                    }
                    if let Some(Some(f)) = s.fever.as_mut() {
                        f.wins += 1;
                        f.points += h.points;
                    }
                    for (s, v) in seats.iter_mut().zip(&h.scores) {
                        s.score = *v;
                    }
                    result
                        .get_or_insert_with(|| ResultView {
                            horas: Vec::new(),
                            ryukyoku: None,
                        })
                        .horas
                        .push(h.clone());
                    if let Some(v) = horas_in_kyoku.as_mut() {
                        v.push(h.clone());
                    }
                    actor = Some(h.actor);
                }
                Body::Ryukyoku(r) => {
                    for (s, h) in seats.iter_mut().zip(&r.hands) {
                        if let Some(h) = h {
                            merge_drawn(s);
                            s.hand = h.clone();
                            sort_tiles(&mut s.hand);
                        }
                    }
                    for (s, v) in seats.iter_mut().zip(&r.scores) {
                        s.score = *v;
                    }
                    result = Some(ResultView {
                        horas: Vec::new(),
                        ryukyoku: Some(r.clone()),
                    });
                    actor = r.actor;
                }
                Body::KyokuEnd(k) => {
                    for (s, v) in seats.iter_mut().zip(&k.scores) {
                        s.score = *v;
                    }
                    kyotaku = k.kyotaku;
                    honba = ks.honba;
                    // フィーバーの卓では、レーキが 0 でも・牌譜に欄がなくても必ず書く（オーナー 2026-12-16）
                    rake = k
                        .rake
                        .clone()
                        .or_else(|| self.rules.fever.enabled().then(|| vec![0; n]));
                    chips = self.rules.chips.enabled.then(|| k.chips.clone());
                }
                Body::GameStart(_) | Body::GameEnd(_) => {
                    return Err(ctx("game event inside a kyoku".into()));
                }
            }
            out.push(TableView {
                kyoku_idx,
                event_idx: e.event_idx,
                event_type: event_type(&e.body).into(),
                actor,
                bakaze: ks.bakaze.clone(),
                kyoku: ks.kyoku,
                honba,
                kyotaku,
                oya: ks.oya,
                dora_indicators: dora.clone(),
                live_remaining: wall.live_remaining() as u32,
                junme: normal_draws.saturating_sub(1) / n as u32 + 1,
                seats: seats.clone(),
                result: result.clone(),
                horas_in_kyoku: horas_in_kyoku.clone(),
                rake: rake.clone(),
                chips: chips.clone(),
            });
        }
        Ok(out)
    }
}

pub fn event_type(b: &Body) -> &'static str {
    match b {
        Body::GameStart(_) => "game_start",
        Body::KyokuStart(_) => "kyoku_start",
        Body::Tsumo(_) => "tsumo",
        Body::Dahai(_) => "dahai",
        Body::Yokoku(_) => "yokoku",
        Body::Reach(_) => "reach",
        Body::ReachAccepted(_) => "reach_accepted",
        Body::Chi(_) => "chi",
        Body::Pon(_) => "pon",
        Body::Daiminkan(_) => "daiminkan",
        Body::Ankan(_) => "ankan",
        Body::Kakan(_) => "kakan",
        Body::Kita(_) => "kita",
        Body::Dora(_) => "dora",
        Body::Hora(_) => "hora",
        Body::Ryukyoku(_) => "ryukyoku",
        Body::KyokuEnd(_) => "kyoku_end",
        Body::GameEnd(_) => "game_end",
    }
}
