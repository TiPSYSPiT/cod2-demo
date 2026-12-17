/* Tab 1 - Scoreboard: per team, sortable, totals; spectators below. */
(function (C2) {
  'use strict';
  const { el, fmtTime, na, approx, sortableTable } = C2.ui;

  const kd = p => (p.kills == null || p.deaths == null ? null : p.deaths === 0 ? p.kills : p.kills / p.deaths);
  const fmtPct = v => Math.round(v) + ' %';
  const round2 = v => v == null ? null : Math.round(v * 100) / 100;
  // the combat statistics (combat.js): rounds with 3+ kills
  const multi3 = p => (p.combat ? p.combat.multi[3] + p.combat.multi[4] + p.combat.multi[5] : 0);
  const round1 = v => v == null ? null : Math.round(v * 10) / 10;
  // DMG / ADR (js/c2/analysis/hits.js - the one place damage is worked out)
  const DMG_TITLE = 'damage dealt: the effective damage of the hits on enemies while a match round was live - each hit counts up to the health the ' +
    'victim had left (no overkill; the health regenerates as in the game). Damage on teammates is not counted (shown in the tooltip)';
  const ADR_TITLE = 'average damage per round: DMG / the match rounds the player played (on a team and spawned when the round went live)';
  /** why a player has no DMG */
  const noDamage = p => (p.damageIncomplete
    ? p.damageIncomplete + (p.damageIncomplete === 1 ? ' bullet kill' : ' bullet kills') + ' of this player without a hit in the demo: the server did not send all his hits'
    : 'no hits on players in this demo');
  /** the ≈ of a player's DMG / ADR */
  const damageMark = p => (p.damageApprox ? approx(p.damageApprox + ' of ' + p.damageHits + (p.damageHits === 1 ? ' hit' : ' hits') + ' calculated: the demo has the hit, but not its amount' +
    (p.isPov ? '' : ". Grenade damage that did not kill is not in the demo")) : null);
  const byScore = (a, b) => (b.score == null ? -Infinity : b.score) - (a.score == null ? -Infinity : a.score);

  /** team totals as numbers (shared by the table and the JSON download) */
  function teamTotals(rows) {
    const sum = k => rows.reduce((a, p) => a + (p[k] || 0), 0);
    const csum = k => rows.reduce((a, p) => a + (p.combat ? p.combat[k] : 0), 0);
    const K = sum('kills'), D = sum('deaths'), ownK = sum('ownKills'), HS = sum('headshots');
    // (players without a number are not in the team's; its ADR = its damage / the rounds of the players counted: the average player)
    const counted = rows.filter(p => p.damage != null), dsum = k => (counted.length ? counted.reduce((a, p) => a + (p[k] || 0), 0) : null), dmg = dsum('damage'), played = dsum('roundsPlayed');
    return { score: sum('score'), kills: K, assists: rows.some(p => p.assists != null) ? sum('assists') : null, deaths: D, kd: D ? K / D : K,
      damage: dmg, adr: dmg != null && played ? dmg / played : null, teamDamage: dsum('teamDamage'), roundsPlayed: rows.some(p => p.roundsPlayed != null) ? played : null,
      damageMissing: rows.length - counted.length, damageApprox: dsum('damageApprox') || 0,
      nadeKills: sum('nadeKills'), nadeDeaths: sum('nadeDeaths'), tk: sum('teamkills'), teamKilled: sum('teamKilled'), hsPercent: ownK ? HS / ownK * 100 : null, plants: sum('plants'), defuses: sum('defuses'),
      openingKills: csum('openingKills'), openingDeaths: csum('openingDeaths'), trades: csum('trades'), multi3: rows.reduce((a, p) => a + multi3(p), 0),
      clutchesWon: csum('clutchesWon'), clutchesPlayed: csum('clutchesPlayed'),
      zpamDamage: rows.some(p => p.zpam && p.zpam.damage != null) ? rows.reduce((a, p) => a + (p.zpam && p.zpam.damage || 0), 0) : null,
      zpamScore: rows.some(p => p.zpam && p.zpam.score != null) ? rows.reduce((a, p) => a + (p.zpam && p.zpam.score || 0), 0) : null };
  }

  /** the scoreboard as plain JSON: map, record date, half scores, then teams (in table order),
   * players by score, team totals */
  function scoreJson(d) {
    const m = d.meta;
    const shown = d.teams.filter(t => d.players.some(p => p.team === t.key));
    // half scores in the order of "teams"; only halves in the recording. complete: false = the half
    // started before the recording (its earlier rounds are missing); half: null = number unknown
    const hi = d.halfInfo;
    const n = Math.max(0, ...shown.map(t => t.halves.length));
    const halves = [];
    for (let i = 0; i < n; i++) {
      if (shown.every(t => t.halves[i] == null)) continue;
      const rounds = shown.map(t => t.halves[i] || 0);
      halves.push({ half: hi.unknown ? null : i + 1, score: rounds.join(':'), rounds, complete: !(hi.firstPartial && !halves.length) });
    }
    const head = {
      map: m.map || null,
      // YYYYMMDDHHMMSS; the demo stores no recording date: map start time on the server, else the file date
      recordDate: m.recordDate ? m.recordDate.stamp : null,
      recordDateSource: m.recordDate ? (m.recordDate.fileDate ? 'file date' : 'g_mapStartTime') : null,
      halves
    };
    const initial = d.initialScore.A + d.initialScore.B;
    if (initial) {
      head.recordingStartedAt = shown.map(t => d.initialScore[t.key]).join(':');
      if (hi.heuristic) head.halfNumberSource = 'ruleset (MR/OT) and the score at the start of the recording';
    }
    const teams = [];
    for (const t of d.teams) {
      const rows = d.players.filter(p => p.team === t.key);
      if (!rows.length) continue;
      const tot = teamTotals(rows);
      teams.push({
        clan: t.name,
        roundsWon: C2.rounds.hasRounds(d) ? t.wins : null,
        players: rows.slice().sort(byScore).map(p => Object.assign({
          name: p.cleanName,
          score: p.score,
          kills: p.kills,
          assists: p.assists,
          deaths: p.deaths,
          kd: round2(kd(p)),
          damage: p.damage,
          damageByRound: p.damageByRound,
          damageIncomplete: p.damageIncomplete,
          adr: round1(p.adr),
          teamDamage: p.teamDamage,
          roundsPlayed: p.roundsPlayed,
          damageCalculated: p.damage != null && p.damageApprox > 0,
          nadeKills: p.nadeKills,
          nadeDeaths: p.nadeDeaths,
          tk: p.teamkills,
          teamKilled: p.teamKilled,
          hsPercent: p.headshotPct == null ? null : Math.round(p.headshotPct),
          plants: p.plants,
          defuses: p.defuses
        }, p.combat ? { openingKills: p.combat.openingKills, openingDeaths: p.combat.openingDeaths, trades: p.combat.trades,
          multikills: p.combat.multi, clutchesWon: p.combat.clutchesWon, clutchesPlayed: p.combat.clutchesPlayed } : null,
        p.zpam ? { zpam: { score: p.zpam.score, damage: p.zpam.damage, grenadeKills: p.zpam.grenades, plants: p.zpam.plants, defuses: p.zpam.defuses } } : null,
        p.isPov ? { pov: true } : null)),
        teamTotal: Object.assign(tot, { kd: round2(tot.kd), adr: round1(tot.adr), hsPercent: tot.hsPercent == null ? null : Math.round(tot.hsPercent) })
      });
    }
    return Object.assign(head, { teams });
  }

  function render(root, app) {
    const d = app.data;
    const noMatch = d.match && d.match.start == null && d.meta.isSearchAndDestroy;
    // K and D come from the kill feed (match rounds); the game's scoreboard (deaths only) checks D (build.js)
    const approxStats = (p, col) => p.statsSource === 'killfeed'
      ? approx('no scoreboard entry for this player - counted from the kill feed, not checked against the game')
      : p.statsSource === 'killfeed-differs' && col === 'deaths'
        ? approx('the game’s scoreboard counts ' + p.scoreboardDeaths + ' deaths - ' + p.deaths + ' here from the kill feed of the match rounds')
        : null;
    const noRounds = !d.rounds.some(r => r.kind === 'round');
    const damageTip = (dmg, team, played) => 'DMG ' + dmg + (played != null ? ' in ' + played + (played === 1 ? ' round' : ' rounds') : '') + (team ? ' · +' + team + ' on teammates (not counted)' : '');
    const noAdr = () => na(noRounds ? 'no rounds in this game mode (ADR needs match rounds)' : 'no match round played');
    // The columns in display order - the only place that defines them. Header (label, title),
    // cells (render / key), sorting (sort / key), team total (total(tot), tot = teamTotals()) and
    // the width class (cls -> <col>, styles.css) all come from here, so they cannot get out of step.
    const slotNote = p => 'one player slot used under several names, probably by different people: ' + p.slotUsers.map(u => u.name + ' (' + u.used + ')').join(', ') + '. Their numbers are counted together';
    const columns = [
      {
        key: 'clan', label: 'Clan', cls: 'col-clan', sort: p => p.clan || '',
        render: p => p.clan ? [p.clan, p.clanHeuristic ? approx('clan tag taken from the name') : null] : '',
        cellTitle: p => p.clan || null
      },
      {
        key: 'player', label: 'Player', cls: 'col-player', sort: p => p.cleanName.toLowerCase(),
        render: p => [
          p.slotUsers ? [approx(slotNote(p)), ' '] : null,          // (first: a long pair of names is cut)
          app.playerNode(p.client),
          p.isPov ? [' ', el('span', { class: 'badge pov', title: 'the player who recorded the demo' }, 'POV')] : null,
          p.leftEarly ? [' ', el('span', { class: 'badge left', title: 'left the server at ' + fmtTime(p.leftAt) }, 'left ' + fmtTime(p.leftAt))] : null
        ],
        cellTitle: p => (p.slotUsers ? slotNote(p) : p.cleanName) + (p.isPov ? ' (POV)' : '') + (p.leftEarly ? ' - left at ' + fmtTime(p.leftAt) : ''),
        total: () => 'Team total'
      },
      { key: 'score', label: 'Score', render: p => p.score == null ? na(noMatch ? 'no match round in the demo (warm-up only)' : 'not in any scoreboard of the demo') : String(p.score), total: t => t.score },
      { key: 'kills', label: 'K', render: p => [String(p.kills), approxStats(p, 'kills')], total: t => t.kills },
      {
        // CoD2 itself counts no assists: zPAM's own count, from its scoreboard in the demo (build.js)
        key: 'assists', label: 'A', title: "Assists: zPAM's own count (the previous enemy attacker of the victim within 5 s before a kill), taken from zPAM's scoreboard in the demo - CoD2 itself has no assists",
        render: p => p.assists == null ? na("no value for this player in zPAM's scoreboard of this demo")
          : [String(p.assists), p.assistsApprox ? approx("zPAM's scoreboard as of " + fmtTime(p.assistsAt) + ' - assists from later kills are missing') : null],
        cellTitle: p => p.assists == null ? null : 'zPAM scoreboard at ' + fmtTime(p.assistsAt),
        total: t => t.assists == null ? '–' : t.assists
      },
      { key: 'deaths', label: 'D', render: p => [String(p.deaths), approxStats(p, 'deaths')], total: t => t.deaths },
      { key: 'kd', label: 'K/D', sort: kd, title: 'kills / deaths; with 0 deaths K/D = kills', render: p => kd(p) == null ? '' : kd(p).toFixed(2), total: t => t.kd.toFixed(2) },
      {
        key: 'damage', label: 'DMG', title: DMG_TITLE, sort: p => p.damage,
        render: p => (p.damage == null ? na(noDamage(p)) : [el('span', { title: damageTip(p.damage, p.teamDamage, p.roundsPlayed) }, String(p.damage)), damageMark(p)]),
        total: t => (t.damage == null ? na('no player of the team has a number') : [el('span', { title: damageTip(t.damage, t.teamDamage, t.roundsPlayed) }, String(t.damage)),
          t.damageMissing ? approx(t.damageMissing + (t.damageMissing === 1 ? ' player' : ' players') + ' without a number not counted') : t.damageApprox ? approx('the sum of the players: calculated hits in it') : null])
      },
      {
        key: 'adr', label: 'ADR', title: ADR_TITLE + ". Team total: the team's DMG / its players' rounds", sort: p => p.adr,
        render: p => (p.damage == null ? na(noDamage(p)) : p.adr == null ? noAdr()
          : [el('span', { title: p.damage + ' damage / ' + p.roundsPlayed + (p.roundsPlayed === 1 ? ' round' : ' rounds') }, p.adr.toFixed(1)), damageMark(p)]),
        total: t => (t.damage == null ? na('no player of the team has a number') : t.adr == null ? noAdr()
          : [el('span', { title: t.damage + " damage / the players' " + t.roundsPlayed + ' rounds' }, t.adr.toFixed(1)), t.damageMissing || t.damageApprox ? approx('see DMG') : null])
      },
      {
        key: 'headshotPct', label: 'HS %',
        title: 'headshot kills / kills, both counted from the kill feed of this demo (match rounds; no team kills or suicides). The game scoreboard has no headshots.',
        render: p => p.headshotPct == null
          ? el('span', { class: 'dim', title: 'no kills in the kill feed' }, '–')
          : el('span', { title: p.headshots + ' of ' + p.ownKills + ' kills (kill feed)' }, fmtPct(p.headshotPct)),
        total: t => t.hsPercent == null ? '–' : fmtPct(t.hsPercent)
      },
      { key: 'teamkills', label: 'TK', title: 'Teamkills (killed a teammate)', render: p => String(p.teamkills), total: t => t.tk },
      { key: 'teamKilled', label: 'TKd', title: 'Times killed by a teammate', render: p => String(p.teamKilled), total: t => t.teamKilled },
      { key: 'nadeKills', label: 'Nade K', title: 'Kills with frag grenades', render: p => String(p.nadeKills), total: t => t.nadeKills },
      { key: 'nadeDeaths', label: 'Nade D', title: 'Deaths by frag grenades', render: p => String(p.nadeDeaths), total: t => t.nadeDeaths },
      {
        key: 'opening', label: 'Open', title: 'opening duels won - lost: the first kill of a round (first blood) made / suffered',
        sort: p => (p.combat ? p.combat.openingKills - p.combat.openingDeaths : 0),
        render: p => (p.combat ? p.combat.openingKills + '–' + p.combat.openingDeaths : ''), total: t => t.openingKills + '–' + t.openingDeaths
      },
      {
        key: 'trades', label: 'Trades', title: 'trade kills: killed the enemy who had killed a teammate within ' + C2.combat.TRADE_MS / 1000 + ' s',
        sort: p => (p.combat ? p.combat.trades : 0), render: p => String(p.combat ? p.combat.trades : 0), total: t => t.trades
      },
      {
        key: 'multi', label: '3K+', title: 'rounds with 3 or more kills (hover a cell for 2K / 3K / 4K / 5K)', sort: multi3,
        render: p => el('span', { title: p.combat ? '2K ' + p.combat.multi[2] + ' · 3K ' + p.combat.multi[3] + ' · 4K ' + p.combat.multi[4] + ' · 5K ' + p.combat.multi[5] : '' }, String(multi3(p))),
        total: t => t.multi3
      },
      {
        key: 'clutch', label: 'Clutch', title: 'clutches won / played: the last player of the team alive against one or more enemies (1vX); won when the team won the round',
        sort: p => (p.combat ? p.combat.clutchesWon * 100 + p.combat.clutchesPlayed : 0),
        render: p => el('span', { title: p.combat && p.combat.clutches.length ? p.combat.clutches.map(c => '1v' + c.vs + (c.won ? ' won' : ' lost')).join(', ') : '' },
          p.combat ? p.combat.clutchesWon + '/' + p.combat.clutchesPlayed : ''),
        total: t => t.clutchesWon + '/' + t.clutchesPlayed
      },
      {
        key: 'zpamScore', label: 'zPts', sort: p => (p.zpam ? p.zpam.score : null),
        title: "zPAM's own score from its scoreboard in the demo: a kill 1, an assist 0.5, a team kill -1 (sd.gsc)",
        render: p => (p.zpam && p.zpam.score != null ? [String(p.zpam.score), p.zpam.approx ? approx("zPAM's scoreboard as of " + fmtTime(p.zpam.at) + ' - later changes are missing') : null]
          : na("no value for this player in zPAM's scoreboard of this demo")),
        total: t => (t.zpamScore == null ? '–' : String(Math.round(t.zpamScore * 10) / 10))
      },
      {
        key: 'zpamDamage', label: 'zDmg', sort: p => (p.zpam ? p.zpam.damage : null),
        title: "zPAM's own damage points as its scoreboard shows them, not hp: 1 for a bolt-action hit, 0.5 for a hit with another gun (no pistols), on an enemy who survived. The real damage: DMG",
        render: p => (p.zpam && p.zpam.damage != null ? [(p.zpam.damage / 100).toFixed(1), p.zpam.approx ? approx("zPAM's scoreboard as of " + fmtTime(p.zpam.at) + ' - later changes are missing') : null]
          : na("no value for this player in zPAM's scoreboard of this demo")),
        total: t => (t.zpamDamage == null ? '–' : (t.zpamDamage / 100).toFixed(1))
      },
      { key: 'plants', label: 'Plants', title: 'bomb plants (server message "planted the bomb", match rounds only)', total: t => t.plants },
      { key: 'defuses', label: 'Defuses', title: 'bomb defuses (server message "defused the bomb", match rounds only)', total: t => t.defuses }
    ];
    // no assists anywhere in the demo (stock CoD2, or zPAM's scoreboard never sent to the recording player): no A column
    if (!d.players.some(p => p.assists != null)) columns.splice(columns.findIndex(c => c.key === 'assists'), 1);
    // zPAM's own score / damage only where its scoreboard is in the demo (zPAM 3)
    if (!d.players.some(p => p.zpam)) for (const k of ['zpamScore', 'zpamDamage']) columns.splice(columns.findIndex(c => c.key === k), 1);
    // every column after Player is a statistics column: numeric, right-aligned, sharing the width
    // the fixed Clan and Player columns leave (styles.css; cut names: tooltip)
    // (the ones with one or two digits a little narrower, for the headers of the others)
    const small = new Set(['kills', 'assists', 'deaths', 'teamkills', 'teamKilled', 'multi']);
    for (const c of columns) if (!c.cls) { c.cls = 'col-stat' + (small.has(c.key) ? ' col-small' : ''); c.num = true; }
    const groups = [];
    for (const t of d.teams) {
      const rows = d.players.filter(p => p.team === t.key);
      if (!rows.length) continue;
      const tot = teamTotals(rows);
      groups.push({
        label: el('span', null, ((d.teamFactions && d.teamFactions[t.key]) || []).map(([, f]) => C2.ui.factionIcon(f, 14)), ' ', t.name,
          t.nameHeuristic && !t.renamed ? approx(app.teamNameNote(t.key)) : null, C2.rounds.hasRounds(d) ? el('span', { class: 'dim' }, '  —  ' + t.wins + ' rounds won') : null),
        cls: t.key === 'A' ? 'a' : 'b', rows,
        totals: Object.fromEntries(columns.filter(c => c.total).map(c => [c.key, c.total(tot)]))
      });
    }
    const specs = d.players.filter(p => p.team === 'spectator');
    if (specs.length) groups.push({ label: 'Spectators', cls: 'spec', rows: specs });
    root.append(
      el('div', { class: 'toolbar' },
        el('button', {
          class: 'tb', title: 'teams, players (by score) and team totals as JSON',
          onclick: () => app.download(C2.exportName.buildExportFileName(d), JSON.stringify(scoreJson(d), null, 2))
        }, C2.ui.icon('download', 's'), 'Download score (JSON)')),
      el('p', { class: 'note' }, 'Only the regular match time counts: no warm-up, halftime, timeouts or aftermatch' +
        (d.match && d.match.end != null ? ' (official match end ' + fmtTime(d.match.end) + ')' : '') + '. ',
        'Score: the game’s scoreboard as it stood at the match end (reconnected players: sessions summed). ',
        'Click a column header to sort. K and D are counted from the kill feed (the game’s scoreboard has no kills; its deaths match D unless marked). ', el('span', { class: 'approx' }, '≈'), ' marks values completed from the kill feed or not confirmed by the game. ',
        'HS %, TK, Nade K / D, Open, Trades, 3K+, Clutch, Plants and Defuses are not in the game’s scoreboard - they are counted from the kill feed and the bomb messages of this demo (only the recorded rounds; ',
        'team kills only while a match round is live, not in warm-up or pauses).',
        columns.some(c => c.key === 'assists') ? ' A (assists) is zPAM’s own count from its scoreboard in the demo - CoD2 has no assists; ≈ there: an older zPAM scoreboard.' : '',
        columns.some(c => c.key === 'zpamDamage') ? ' zPts and zDmg are zPAM’s own score and damage points from its scoreboard (not hp).' : '',
        ' DMG and ADR: the demo has every hit, but for most of them not the amount - it is calculated from the hit, the weapon and the victim’s health (≈).'),
      sortableTable(columns, groups, { sortKey: 'score', asc: false, cls: 'scoreboard', rowClass: p => (p.isPov ? 'pov ' : '') })
    );
  }

  C2.tabs.scoreboard = { render, scoreJson };
})(window.C2);
