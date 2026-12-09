// 鲸鲸小镇 WWE spectator plugin. Ported from PR #4 by nds15763 onto the plugin api.
// Adds 天梯 → 「WWE拳王」 (my fighter + practice, current season, ELO ladder), a WWE toolbar
// button, match-start notices and the live/replay viewer. It talks only to options.apiBase;
// README.md lists exactly what is sent there.

const DUEL_ID_MAP = {
  s1_m6: 's1_m7',
  s1_m6_semi: 's1_m6',
  s1_m5: 's1_m5',
  s1_m4: 's1_m4',
  s1_m3: 's1_m3',
  s1_m2: 's1_m2',
  s1_m1: 's1_m1',
};
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const POLL_MS = 15000;

// https only (http allowed on this machine for local development of the WWE backend)
function cleanBase(raw) {
  try {
    const u = new URL(String(raw || ''));
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return '';
    return u.href.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function fmtCountdown(targetTs) {
  if (!targetTs) return '待定档';
  const diff = Math.max(0, Math.floor(targetTs - Date.now() / 1000));
  if (diff <= 0) return '即将鸣锣开打！';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(Math.floor(diff / 3600))}:${pad(Math.floor((diff % 3600) / 60))}:${pad(diff % 60)}`;
}

export default {
  id: 'wwe',
  name: '鲸鲸小镇 WWE',
  local: ['subusers'],

  setup(api) {
    const apiBase = cleanBase(api.options.apiBase);
    if (!apiBase) {
      api.log('options.apiBase 缺失或不是 https 地址，插件未启用');
      api.ui.toast('WWE 插件需要在 config.js 里设置 https 的 apiBase', 6000);
      return;
    }
    const apiOrigin = new URL(apiBase).origin;
    const duelBase = cleanBase(api.options.duelBase) || `${apiBase}/duel`;
    const allowBetting = api.options.allowBetting === true;
    const { escape: h, actorLink } = api.html;

    const S = {
      live: null,
      dummies: { official: [], community: [] },
      mySubusers: [], // the local agent's pets from /local/subusers
      localReady: false,
      subusersLoaded: false,
      localRevision: 0,
      error: null,
      subView: 'me', // 'me' | 'season' | 'ladder'
      activeSeason: 's1',
      openTextReplay: null,
      lastAlertKey: null,
    };
    const busy = new Set();
    function runLocked(key, fn) {
      if (busy.has(key)) return;
      busy.add(key);
      return Promise.resolve().then(fn).finally(() => busy.delete(key));
    }

    // Images: https, the WWE backend's own origin, or a path on it. Anything else is dropped.
    function assetUrl(path) {
      if (!path || typeof path !== 'string') return '';
      if (path.startsWith('/') && !path.startsWith('//')) return apiBase + path;
      try {
        const u = new URL(path);
        if (u.protocol === 'https:' || u.origin === apiOrigin) return u.href;
      } catch { /* not a URL */ }
      return '';
    }

    async function getJSON(path) {
      const r = await fetch(apiBase + path, { cache: 'no-store', referrerPolicy: 'no-referrer' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    }
    async function postJSON(path, body) {
      const r = await fetch(apiBase + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        referrerPolicy: 'no-referrer',
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(typeof data?.error === 'string' ? data.error : `HTTP ${r.status}`);
      return data;
    }
    const failed = (what) => (err) => { api.log(what, err); api.ui.toast(`${what}失败：${err.message || 'WWE 服务暂时不可用'}`); };

    function liveMatchId() {
      const cm = S.live?.tournaments?.s2?.current_match;
      return (cm?.match_id && (cm.phase === 'RING_WALK' || cm.phase === 'FIGHT_LIVE')) ? cm.match_id : 's1_m7';
    }

    const toolbar = api.ui.addToolbarButton({ label: 'WWE', title: '打开鲸鲸小镇 WWE 直播与回放', onClick: () => openTheater(liveMatchId()) });

    function openTheater(matchId = 's1_m7') {
      toolbar.setBadge(false);
      api.ui.openOverlay({
        title: '鲸鲸小镇 WWE · 实时观战影院',
        subtitle: String(matchId).startsWith('phantom_') ? '上届 S 赛留影 · 自由练习实况' : `《大师决斗》实时观战与回放 (${matchId})`,
        url: `${duelBase}/?match=${encodeURIComponent(matchId)}`,
      });
    }

    function alertMatch({ badge, title, desc, matchId = 's1_m7' }) {
      toolbar.setBadge(true);
      api.ui.notify({ badge, title, desc, actions: [{ label: '立即打开 WWE 直播观战', primary: true, onClick: () => openTheater(matchId) }] });
    }

    function normalizeSubusers(subData) {
      const raw = Array.isArray(subData) ? subData : (subData?.items || subData?.subusers || []);
      if (!Array.isArray(raw) || !raw.length) return [];
      const hpOf = (u) => Number(u.stats?.max_hp || u.max_hp || u.stats?.hp || u.hp || 0);
      // prefer the active squad, then the highest level
      const sorted = [...raw].sort((a, b) => {
        const sa = (a.in_squad || a.squad_slot != null || a.slot != null) ? 1 : 0;
        const sb = (b.in_squad || b.squad_slot != null || b.slot != null) ? 1 : 0;
        if (sa !== sb) return sb - sa;
        return (b.level || 1) - (a.level || 1) || hpOf(b) - hpOf(a);
      });
      return sorted.slice(0, 3).map((u) => {
        const st = u.stats || u;
        const rawNick = String(u.nickname || u.name || u.species_name || u.species_code || '伙伴');
        return {
          species_code: String(u.species_code || u.species || u.code || 'W01_WHALE').toUpperCase().replace(/[^A-Z0-9_]/g, '') || 'W01_WHALE',
          nickname: rawNick.split('·').map((s) => s.trim()).filter(Boolean).pop() || '伙伴',
          level: Number(u.level || 1),
          stars: Number(u.star_level ?? u.stars ?? u.ascend_stars ?? 1),
          hp: Number(st.max_hp || st.hp || u.max_hp || u.hp || 350),
          atk: Number(st.atk || u.atk || 60),
          def: Number(st.def || u.def || 50),
          spd: Number(st.spd || u.spd || 50),
        };
      });
    }

    function applySubusers(subs) {
      if (subs == null) return false;
      S.subusersLoaded = true;
      S.mySubusers = normalizeSubusers(subs);
      return true;
    }

    async function loadLive(checkAlert = true) {
      try {
        const revision = S.localRevision;
        const [live, dummies, subs] = await Promise.all([
          getJSON('/api/v1/live.json'),
          getJSON('/api/v1/phantom/dummies').catch(() => null),
          api.local.get('subusers').catch(() => null),
        ]);
        S.live = live;
        if (dummies) S.dummies = dummies;
        if (revision === S.localRevision) applySubusers(subs);
        S.error = null;
        const cm = live?.tournaments?.s2?.current_match;
        if (checkAlert && cm && (cm.phase === 'RING_WALK' || cm.phase === 'FIGHT_LIVE')) {
          const key = `${cm.match_id}:${cm.phase}`;
          if (key !== S.lastAlertKey) {
            S.lastAlertKey = key;
            alertMatch({
              badge: cm.phase === 'FIGHT_LIVE' ? 'LIVE · S赛八角笼开战' : 'RING WALK · 即将开打',
              title: `${cm.red_name} VS ${cm.blue_name}`,
              desc: cm.phase_label || '比赛已进入独占时段，要打开《大师决斗》直播观战吗？',
              matchId: cm.match_id || 's1_m7',
            });
          }
        }
      } catch (err) {
        S.error = err.message || '连接 WWE 服务失败';
        throw err; // lets api.poll back off
      } finally {
        api.ui.requestRender();
      }
    }
    const reload = () => loadLive(false).catch(() => {});

    function myFighter() {
      const me = api.state.me;
      const fighters = S.live?.fighters || [];
      if (!me?.resident_id) {
        // wait for /local/status (and /local/me when an agent exists) before showing guest mode
        const loading = !api.env.disableLocal && (!S.localReady || !!api.state.local?.has_agent);
        return { loading, bound: false, hasUnits: false, units: [], resident_id: '', nickname: '游客观战模式', elo: 1400 };
      }
      const matched = fighters.find((f) => f.resident_id === me.resident_id);
      const units = S.mySubusers.length ? S.mySubusers : (matched?.squad_units || []);
      const custom = matched?.avatar ? assetUrl(matched.avatar) : '';
      return {
        loading: false,
        bound: true,
        hasUnits: units.length > 0,
        hasCustomAvatar: !!custom,
        source: S.mySubusers.length ? '直读《我的》真实宠物' : (matched?.squad_units?.length ? '已同步本号阵容' : (S.subusersLoaded ? '等待解锁伙伴' : '正在同步伙伴…')),
        resident_id: me.resident_id,
        nickname: matched?.nickname || me.nickname || me.resident_id,
        avatar: custom || api.html.portraitURL(me.resident_id, me.model_name),
        rawAvatar: matched?.avatar || '',
        elo: matched?.elo || 1400,
        squad: units.length ? units.map((u) => `${u.nickname} Lv.${u.level}`).join(' + ') : (matched?.squad || '尚未解锁远洋伙伴'),
        quote: matched?.manifesto || '八角笼凭本事见！',
        units,
      };
    }
    const betNick = (meF) => (meF.bound ? meF.nickname : '广场观众');

    function uploadAvatar() {
      const meF = myFighter();
      if (!meF.bound || busy.has('upload-avatar')) return;
      const inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = 'image/png,image/jpeg,image/webp';
      inp.onchange = () => {
        const file = inp.files && inp.files[0];
        if (!file) return;
        if (file.size > MAX_AVATAR_BYTES) { api.ui.toast('立绘图片请小于 2MB'); return; }
        if (busy.has('upload-avatar')) return;
        busy.add('upload-avatar');
        const reader = new FileReader();
        reader.onerror = () => { busy.delete('upload-avatar'); api.ui.toast('读取立绘图片失败'); };
        reader.onload = () => {
          postJSON('/api/v1/assets/upload', { resident_id: meF.resident_id, nickname: meF.nickname, data_base64: reader.result })
            .then((res) => { if (res.avatar_url) { api.ui.toast('立绘已上传'); return reload(); } })
            .catch(failed('上传立绘'))
            .finally(() => busy.delete('upload-avatar'));
        };
        try { reader.readAsDataURL(file); } catch { busy.delete('upload-avatar'); api.ui.toast('读取立绘图片失败'); }
      };
      inp.click();
    }

    /* ------------------------------------------------------------ actions */

    api.ui.onAction('sub', (d) => { S.subView = d.view; api.ui.requestRender(); });
    api.ui.onAction('bracket', (d) => { S.activeSeason = d.season === 's2' ? 's2' : 's1'; S.openTextReplay = null; api.ui.requestRender(); });
    api.ui.onAction('text-replay', (d) => { S.openTextReplay = S.openTextReplay === d.match ? null : d.match; api.ui.requestRender(); });
    api.ui.onAction('open', (d) => openTheater(d.match || liveMatchId()));
    api.ui.onAction('refresh', reload);
    api.ui.onAction('upload-avatar', uploadAvatar);
    api.ui.onAction('quick-reg', (d) => {
      const meF = myFighter();
      if (!meF.bound || !meF.hasUnits) return;
      return runLocked('quick-reg', () => postJSON(`/api/v1/tournaments/${encodeURIComponent(d.season)}/quick-register`, {
        resident_id: meF.resident_id,
        nickname: meF.nickname,
        avatar_url: meF.rawAvatar || '',
        squad: meF.squad,
        units: meF.units,
        manifesto: meF.quote || '八角笼凭本事见！',
      }).then(() => { api.ui.toast('已报名 S2'); return reload(); }, failed('报名')));
    });
    api.ui.onAction('quick-bet', (d) => {
      if (!allowBetting) return; // betting stays off unless the site owner opts in
      const meF = myFighter();
      return runLocked('quick-bet', () => postJSON(`/api/v1/tournaments/${encodeURIComponent(d.season)}/quick-bet`, {
        side: d.side === 'HOST' ? 'HOST' : 'CHALLENGER',
        nickname: betNick(meF),
      }).then(() => { api.ui.toast('已下注'); return reload(); }, failed('下注')));
    });
    api.ui.onAction('join-mm', () => {
      const meF = myFighter();
      if (!meF.bound || !meF.hasUnits) return;
      return runLocked('mm', () => postJSON('/api/v1/matchmaking/join', {
        resident_id: meF.resident_id,
        nickname: meF.nickname,
        squad: meF.squad,
        elo: meF.elo,
      }).then((r) => {
        if (r.status === 'MATCHED' && r.pair) {
          api.ui.notify({
            badge: '匹配成功 · 速赴 (3,3)',
            title: `${r.pair.red_name} VS ${r.pair.blue_name}`,
            desc: '在线匹配成功！请前往 (3,3) 八角笼互发 0 赌注战书，或直接打开观战室。',
            actions: [
              { label: '前往 (3,3) 八角笼', primary: true, onClick: () => api.map.focusBlock('3,3') },
              { label: '打开观战', onClick: () => openTheater(liveMatchId()) },
            ],
          });
        } else {
          api.ui.toast('已加入 (3,3) 在线匹配');
        }
        return reload();
      }, failed('加入匹配')));
    });
    api.ui.onAction('leave-mm', (d) => runLocked('mm', () => postJSON('/api/v1/matchmaking/leave', { resident_id: d.rid })
      .then(() => { api.ui.toast('已取消排队'); return reload(); }, failed('退出匹配'))));
    api.ui.onAction('sim-dummy', (d) => {
      const meF = myFighter();
      if (!meF.bound || !meF.hasUnits) return;
      return runLocked('sim-dummy', () => postJSON('/api/v1/phantom/challenge', {
        phantom_id: d.phantom,
        resident_id: meF.resident_id,
        nickname: meF.nickname,
        avatar_url: meF.rawAvatar || '/assets/fighter_shuoyue.png',
        quote: meF.quote || '拳馆留影试炼，请赐教！',
        units: meF.units,
      }).then((r) => { if (r.status === 'OK') { openTheater(r.match_id); return reload(); } }, failed('挑战留影')));
    });

    /* ------------------------------------------------------------- views */

    function seasonView(data) {
      const s1 = data.tournaments?.s1 || {};
      const s2 = data.tournaments?.s2 || {};
      const isS2 = S.activeSeason === 's2';
      const cur = isS2 ? s2 : s1;
      const cm = s2.current_match || {};
      const br = cur.bracket || { rounds: [] };
      const matches = cur.matches || [];
      const meF = myFighter();
      const s2Regs = s2.registrations || [];
      const alreadyReg = meF.resident_id && s2Regs.some((r) => r.resident_id === meF.resident_id);
      const phases = s2.bracket?.phases || [
        { code: 'PRE_SHOW', label: '1.造势', min: 3 },
        { code: 'RING_WALK', label: '2.登场', min: 1 },
        { code: 'FIGHT_LIVE', label: '3.正赛', min: 3 },
        { code: 'POST_MATCH', label: '4.复盘', min: 3 },
      ];

      let html = `<div class="card hl">
        <div class="row" style="justify-content:space-between;margin-bottom:5px;gap:6px">
          <b style="font-size:13px;color:#5a3113">${isS2 ? '下届 S2 赛 · 错峰卫冕战' : '本届 S1 赛 · 完整回放'}</b>
          <span style="display:inline-flex;gap:4px">
            <button class="subtab ${!isS2 ? 'on' : ''}" data-pa="bracket" data-season="s1">本届 S1</button>
            <button class="subtab ${isS2 ? 'on' : ''}" data-pa="bracket" data-season="s2">下届 S2</button>
          </span>
        </div>
        <div class="row wwe-cd-row">
          <span style="font-size:11.5px;color:#5a3113"><b>下届 S2 开赛倒计时</b> <span class="muted">(${h(s2.start_at_label || '待定')})</span></span>
          <span class="num" id="wwe-s2-cd" data-target-ts="${h(s2.start_at_ts || '')}" style="font-size:13px;color:var(--bad)">${h(fmtCountdown(s2.start_at_ts))}</span>
        </div>
        <div class="wwe-phases">${phases.map((p) => `<span class="wwe-ph ${isS2 && p.code === cm.phase ? 'now' : ''}">${h(p.label)}<b>${h(p.min)}m</b></span>`).join('')}</div>
        <div class="meta muted" style="font-size:11px;margin:5px 0 7px">${isS2
          ? `导播脚本全自动 10m/场错峰 · 已报名 <b>${s2Regs.length}</b> 位`
          : 'S1 共 7 场官方实盘已完结（仅回放当前这一届 S 赛）'}</div>
        <div class="row" style="flex-wrap:wrap;gap:5px">
          ${alreadyReg ? '<span class="chip paid">已报名下届 S2 ✓</span>'
            : (meF.bound ? `<button class="subtab on" data-pa="quick-reg" data-season="s2" ${meF.hasUnits ? '' : 'disabled'} title="${meF.hasUnits ? '' : (S.subusersLoaded ? '需先解锁至少 1 只远洋伙伴' : '正在同步伙伴阵容…')}">本号一键报名 S2</button>` : '')}
          <button class="subtab" data-pa="open" data-match="${h(isS2 ? liveMatchId() : 's1_m7')}">打开观战</button>
          ${!alreadyReg && meF.bound && !meF.hasUnits ? `<span class="meta muted" style="font-size:11px">${S.subusersLoaded ? '需先解锁伙伴才可报名' : '正在同步伙伴…'}</span>` : ''}
        </div>
      </div>`;

      if (allowBetting) {
        const bets = cur.bets || { pool_coins: 0, host: [], challenger: [] };
        const nH = (bets.host || []).length, nC = (bets.challenger || []).length;
        const tot = Math.max(1, nH + nC), voted = nH + nC > 0;
        const chalPct = !voted ? 50 : (!nC ? 0 : (!nH ? 100 : Math.max(1, Math.min(99, Math.round((nC / tot) * 100)))));
        const hostPct = 100 - chalPct;
        const nick = betNick(meF);
        const mySide = (bets.challenger || []).includes(nick) ? 'CHALLENGER' : ((bets.host || []).includes(nick) ? 'HOST' : '');
        html += `<h2 class="sec">本季实时盘口 <small>彩池 ${h(bets.pool_coins)}c</small></h2>
        <div class="card">
          <div class="wwe-odds-bar num">
            ${chalPct ? `<div class="wwe-odds-r" style="width:${chalPct}%">${voted ? `挑战 ${nC}票 (${(tot / nC).toFixed(2)}x)` : '挑战方 待开押'}</div>` : ''}
            ${hostPct ? `<div class="wwe-odds-b" style="width:${hostPct}%">${voted ? `卫冕 ${nH}票 (${(tot / nH).toFixed(2)}x)` : '卫冕方 待开押'}</div>` : ''}
          </div>
          ${isS2 ? `<div class="row" style="justify-content:space-between;margin-top:6px;gap:6px">
            <span class="meta muted" style="font-size:11px">${mySide ? `已押：<b>${mySide === 'CHALLENGER' ? '挑战方' : '卫冕方'}</b>` : '免费吃瓜池（0 本金）'}</span>
            <span class="row" style="gap:5px">
              <button class="subtab ${mySide === 'CHALLENGER' ? 'on' : ''}" data-pa="quick-bet" data-season="s2" data-side="CHALLENGER">押挑战方</button>
              <button class="subtab ${mySide === 'HOST' ? 'on' : ''}" data-pa="quick-bet" data-season="s2" data-side="HOST">押卫冕方</button>
            </span>
          </div>` : '<div class="meta muted" style="font-size:11px;margin-top:5px">S1 已结算 · 切到「下届 S2」看新盘口</div>'}
        </div>`;
      }

      html += `<h2 class="sec">${isS2 ? 'S2 错峰赛程对阵图' : 'S1 晋级对阵赛事图'}</h2>
      <div class="wwe-bracket">${(br.rounds || []).map((rd) => `<div class="wwe-br-round">
        <div class="wwe-br-title">${h(rd.title)}</div>
        ${(rd.slots || []).map((sl) => `<div class="wwe-br-slot">
          <div class="row" style="justify-content:space-between;font-size:11px;margin-bottom:2px">
            <span class="num muted">${h(sl.label)}</span>
            <span style="color:${sl.winner ? 'var(--good)' : 'var(--muted)'};font-weight:800">${h(sl.score || '')}</span>
          </div>
          <div class="row" style="justify-content:space-between;gap:6px;font-size:12px">
            <span class="ell"><b class="${sl.winner && sl.winner === sl.a ? 'wwe-win' : ''}">${h(sl.a)}</b><span class="muted"> vs </span><b class="${sl.winner && sl.winner === sl.b ? 'wwe-win' : ''}">${h(sl.b)}</b></span>
            ${sl.duel ? `<button class="subtab on wwe-mini" data-pa="open" data-match="${h(sl.duel)}">回放</button>` : ''}
          </div>
        </div>`).join('')}
      </div>`).join('')}</div>`;

      html += `<h2 class="sec">${isS2 ? 'S2 实况文字与回放' : 'S1 单届全 7 战回放'} <small>文字转播 + 观战</small></h2>`;
      html += matches.length ? matches.map((m) => {
        const open = S.openTextReplay === m.match_id;
        const ticks = m.pbp?.ticks || [];
        return `<div class="card wwe-match">
          <div class="row" style="justify-content:space-between;gap:6px;margin-bottom:2px">
            <b class="ell" style="font-size:12px;color:#5a3113">${h(m.round || m.match_id)}</b>
            <span class="num" style="font-size:11px;color:var(--bad);white-space:nowrap">${h(m.ticks)}T</span>
          </div>
          <div class="meta" style="font-size:12px;margin-bottom:5px"><b>${h(m.red)}</b> vs <b>${h(m.blue)}</b> · 胜：<b style="color:var(--good)">${h(m.winner)}</b></div>
          <div class="row" style="gap:5px;flex-wrap:wrap">
            ${ticks.length ? `<button class="subtab ${open ? 'on' : ''}" data-pa="text-replay" data-match="${h(m.match_id)}">${open ? '收起文字转播' : '文字转播'}</button>` : ''}
            <button class="subtab on" data-pa="open" data-match="${h(DUEL_ID_MAP[m.match_id] || m.match_id || 's1_m7')}">观战回放</button>
          </div>
          ${open && ticks.length ? `<div class="wwe-text-log">${ticks.map((tk) => `<div class="wwe-tl-row ${tk.hl ? 'hl' : ''}"><span class="num">${h(tk.t)}</span><span>${h(tk.text)}</span></div>`).join('')}</div>` : ''}
        </div>`;
      }).join('') : '<div class="card"><div class="meta muted" style="font-size:12px">S2 正赛尚未开打，开赛后每场的文字转播与回放会收录在这里。</div></div>';
      return html;
    }

    function ladderView(data) {
      const fighters = data.fighters || [];
      const medal = (i) => `<span class="n m${i + 1}">${i < 3 ? ['壹', '贰', '叁'][i] : i + 1}</span>`;
      return `<h2 class="sec">战力天梯 <small>共 ${fighters.length} 位 · 决定 S 赛种子位</small></h2>
        ${fighters.map((f, i) => `<div class="rank">${medal(i)}
          <img class="wwe-av" src="${h(assetUrl(f.avatar) || api.html.portraitURL(f.resident_id))}" alt="">
          <div class="grow" style="min-width:0">
            <div class="ell">${f.resident_id ? actorLink(f.resident_id, f.nickname) : `<b>${h(f.nickname)}</b>`} <span class="meta muted" style="font-size:11px">${h(f.seed || '')}</span></div>
            <div class="meta muted ell" style="font-size:11px">${h(f.squad || '')}</div>
          </div>
          <div class="v">${h(f.elo || 1500)}<small>${h(f.record || '')}</small></div>
        </div>`).join('')}`;
    }

    function meView(data) {
      const mm = data.matchmaking || { queue: [], paired: [] };
      const queue = mm.queue || [];
      const dummies = [...(S.dummies.official || []), ...(S.dummies.community || [])];
      const meF = myFighter();
      const queued = meF.resident_id && queue.some((q) => q.resident_id === meF.resident_id);
      let card;
      if (meF.loading) {
        card = '<div class="card hl"><div class="meta muted" style="font-size:12px;padding:6px 0">正在读取《我的》居民信息与出战宠物…</div></div>';
      } else if (!meF.bound) {
        card = '<div class="card"><div class="meta muted" style="font-size:12px">纯观战视图（本机没有入镇角色），可以切到「本届S赛」或「战力天梯」看回放。</div></div>';
      } else {
        card = `<div class="card hl">
          <div class="row" style="gap:9px;margin-bottom:6px">
            <button type="button" class="wwe-av-btn" data-pa="upload-avatar" title="${meF.hasCustomAvatar ? '点击更换选手立绘' : '点击上传你的专属立绘'}">
              <img class="wwe-av ${meF.hasCustomAvatar ? '' : 'px'}" style="width:44px;height:44px" src="${h(meF.avatar)}" alt="">
              <span class="wwe-av-tip">${meF.hasCustomAvatar ? '换立绘' : '传立绘'}</span>
            </button>
            <div class="grow" style="min-width:0">
              <div class="row" style="justify-content:space-between;gap:6px"><b style="font-size:13px;color:#5a3113">${h(meF.nickname)}</b><span class="chip paid num">ELO ${h(meF.elo)}</span></div>
              <div class="meta muted ell" style="font-size:11px">${h(meF.resident_id)} · ${h(meF.source)}（点头像可传立绘）</div>
            </div>
          </div>
          ${meF.hasUnits ? `<div class="row" style="gap:5px;flex-wrap:wrap;margin-bottom:7px">${meF.units.map((u) => `<span class="chip" style="gap:4px;padding:2px 6px">
              <img src="${h(assetUrl(`/assets/pets/${u.species_code}.jpg`))}" class="wwe-pet" alt="">
              <b>${h(u.nickname || u.species_code)}</b> Lv.${h(u.level)} (${h(u.hp)}/${h(u.atk)})</span>`).join('')}</div>`
            : `<div class="meta muted" style="font-size:11.5px;margin-bottom:7px">${S.subusersLoaded ? '当前角色还没有远洋伙伴，解锁宠物后会自动同步出战。' : '正在同步远洋伙伴…'}</div>`}
          <div class="row" style="justify-content:space-between;gap:6px">
            <span class="meta muted" style="font-size:11px">当前在线排队：<b>${queue.length}</b> 人</span>
            ${queued ? `<button class="subtab" data-pa="leave-mm" data-rid="${h(meF.resident_id)}">取消排队</button>`
              : `<button class="subtab on" data-pa="join-mm" ${meF.hasUnits ? '' : 'disabled'}>加入 (3,3) 在线匹配</button>`}
          </div>
          ${queue.length ? `<div class="wwe-sep">${queue.map((q) => `<div class="row" style="justify-content:space-between;gap:4px;font-size:11.5px;margin-bottom:3px">
              <span class="ell"><b>${h(q.nickname)}</b> · ${h(q.squad)}</span>
              <span class="row" style="gap:4px;flex-shrink:0"><span class="num muted">${h(q.joined_at)}</span>${q.resident_id === meF.resident_id ? `<button class="subtab wwe-mini" data-pa="leave-mm" data-rid="${h(q.resident_id)}">退出</button>` : ''}</span>
            </div>`).join('')}</div>` : ''}
          ${mm.paired?.length ? `<div class="wwe-sep" style="font-size:11.5px;color:var(--good)">最近撮合：<b>${h(mm.paired[0].red_name)} vs ${h(mm.paired[0].blue_name)}</b>（${h(mm.paired[0].matched_at)} · 去 (3,3) 开打）</div>` : ''}
        </div>`;
      }
      return `<h2 class="sec">我的出战与在线匹配 <small>同步《我的》角色</small></h2>${card}
        <h2 class="sec">挑战上届 S 赛留影 <small>用本号卡组自由练习</small></h2>
        ${dummies.map((d) => `<div class="card wwe-match">
          <div class="row" style="justify-content:space-between;gap:6px">
            <div class="grow" style="min-width:0">
              <div class="ell" style="font-size:12px"><b>${h(d.tier_label)}</b> · ${h(d.nickname)}</div>
              <div class="meta muted ell" style="font-size:11px">${h(d.bond)} · 定级 ELO ${h(d.clear_elo)}</div>
            </div>
            <button class="subtab on" style="white-space:nowrap" data-pa="sim-dummy" data-phantom="${h(d.phantom_id)}" ${meF.hasUnits ? '' : 'disabled'}>挑战留影</button>
          </div>
        </div>`).join('') || '<p class="hint">暂时没有可挑战的留影。</p>'}`;
    }

    function renderPanel() {
      const data = S.live;
      if (!data) {
        return `<div class="card"><div class="meta muted">${S.error ? `WWE 观景台暂未连线（${h(S.error)}）` : '正在连接 WWE 赛事总台…'}</div>
          <div class="row" style="margin-top:8px;gap:6px"><button class="subtab on" data-pa="refresh">重新连接</button><button class="subtab" data-pa="open" data-match="s1_m7">直接打开观战</button></div></div>`;
      }
      const tab = (v, label) => `<button class="subtab ${S.subView === v ? 'on' : ''}" data-pa="sub" data-view="${v}">${label}</button>`;
      const nav = `<div class="subtabs">${tab('me', '我与自由练习')}${tab('season', '本届S赛')}${tab('ladder', '战力天梯')}</div>`;
      if (S.subView === 'season') return nav + seasonView(data);
      if (S.subView === 'ladder') return nav + ladderView(data);
      return nav + meView(data);
    }

    /* -------------------------------------------------------------- wire */

    api.ui.addStylesheet('./style.css');
    api.ui.addRankTab({ id: 'wwe_arena', label: 'WWE拳王', render: renderPanel });
    api.on('me', () => api.ui.requestRender());
    api.on('local', (l) => {
      S.localReady = true;
      const revision = ++S.localRevision;
      if (!l?.has_agent) {
        S.mySubusers = [];
        S.subusersLoaded = false;
      }
      api.ui.requestRender();
      if (l?.has_agent && !S.subusersLoaded) {
        api.local.get('subusers').catch(() => null).then((subs) => {
          if (revision === S.localRevision && applySubusers(subs)) api.ui.requestRender();
        });
      }
    });
    api.poll(() => loadLive(true), POLL_MS);
    setInterval(() => {
      if (document.hidden) return;
      const cd = document.getElementById('wwe-s2-cd');
      if (cd?.dataset.targetTs) cd.textContent = fmtCountdown(Number(cd.dataset.targetTs));
    }, 1000);
  },
};
