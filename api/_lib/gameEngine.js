'use strict';

const crypto = require('crypto');

const COLORS = ['r', 'b', 'g', 'y'];
const COLOR_ORDER = { r: 0, b: 1, g: 2, y: 3, w: 4 };
const VALUE_ORDER = {
  '0': 0, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9,
  S: 10, R: 11, '+2': 12, W: 13, '4W': 14
};

const MERCY_LIMIT = 25;
const STARTING_HAND_SIZE = 7;

function parseCard(code) {
  if (typeof code !== 'string' || code.length < 2) return null;
  if (code === 'wW') return { code, color: 'w', value: 'W', isWild: true, isAction: true };
  if (code === 'w4') return { code, color: 'w', value: '+4', isWild: true, isAction: true };
  const color = code[0];
  if (!COLORS.includes(color)) return null;
  const value = code.slice(1);
  if (/^[0-9]$/.test(value)) return { code, color, value, isWild: false, isAction: false };
  if (value === 'S' || value === 'R' || value === '+2') {
    return { code, color, value, isWild: false, isAction: true };
  }
  return null;
}

function cardSortKey(code) {
  const c = parseCard(code);
  if (!c) return 9999;
  const co = COLOR_ORDER[c.color] ?? 9;
  const vo = c.code === 'w4' ? 14 : (VALUE_ORDER[c.value] ?? 99);
  return co * 100 + vo;
}

function sortHand(hand) {
  return [...hand].sort((a, b) => cardSortKey(a) - cardSortKey(b));
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = a[i];
    a[i] = a[j];
    a[j] = tmp;
  }
  return a;
}

function createDeck(mode = 'normal') {
  const deck = [];
  for (const c of COLORS) {
    deck.push(`${c}0`);
    for (let n = 1; n <= 9; n++) {
      deck.push(`${c}${n}`, `${c}${n}`);
    }
    deck.push(`${c}S`, `${c}S`);
    deck.push(`${c}R`, `${c}R`);
    deck.push(`${c}+2`, `${c}+2`);
  }
  for (let i = 0; i < 4; i++) {
    deck.push('wW', 'w4');
  }

  if (mode === 'noMercy') {
    // High-stakes chaotic deck: extra action & penalty cards
    for (const c of COLORS) {
      deck.push(`${c}0`, `${c}7`);
      deck.push(`${c}S`, `${c}R`, `${c}+2`, `${c}+2`);
    }
    for (let i = 0; i < 6; i++) deck.push('w4');
    for (let i = 0; i < 2; i++) deck.push('wW');
  }

  return shuffle(deck);
}

function isPlayable(cardCode, topCardCode, activeColor, drawStack, settings) {
  const card = parseCard(cardCode);
  const top = parseCard(topCardCode);
  if (!card || !top) return false;

  // Pending penalty draw stack: only matching stack card allowed if stacking enabled
  if (drawStack && drawStack.count > 0) {
    if (!settings.stacking) return false;
    if (drawStack.type === '+2') return card.value === '+2';
    if (drawStack.type === '+4') return card.code === 'w4';
    return false;
  }

  if (card.isWild) return true;
  if (card.color === activeColor) return true;
  if (!top.isWild && card.value === top.value) return true;
  return false;
}

function canJumpIn(cardCode, topCardCode, activeColor, drawStack, settings) {
  if (!settings.jumpIn) return false;
  if (drawStack && drawStack.count > 0) return false;
  const card = parseCard(cardCode);
  const top = parseCard(topCardCode);
  if (!card || !top || card.isWild || top.isWild) return false;
  return card.color === top.color && card.value === top.value && card.color === activeColor;
}

function activeSeatOrder(lobby, pub) {
  const winnersSet = new Set(pub.winners || []);
  const elimSet = new Set(pub.eliminated || []);
  return Object.values(lobby.players || {})
    .filter((p) => p && !winnersSet.has(p.uid) && !elimSet.has(p.uid))
    .sort((a, b) => (a.seat ?? 0) - (b.seat ?? 0))
    .map((p) => p.uid);
}

function nextActiveUid(order, currentUid, direction, steps = 1) {
  if (order.length === 0) return null;
  if (order.length === 1) return order[0];
  let idx = order.indexOf(currentUid);
  if (idx === -1) idx = 0;
  const next = (idx + direction * steps + order.length * 10) % order.length;
  return order[next];
}

function drawCards(secret, count) {
  const drawn = [];
  for (let i = 0; i < count; i++) {
    if (!secret.deck || secret.deck.length === 0) {
      // Reshuffle discard pile except top card
      if (!secret.discardPile || secret.discardPile.length <= 1) break;
      const top = secret.discardPile.pop();
      secret.deck = shuffle(secret.discardPile);
      secret.discardPile = [top];
    }
    const card = secret.deck.pop();
    if (card) drawn.push(card);
  }
  return drawn;
}

function computeDeadline(settings, now = Date.now()) {
  const sec = Number(settings.turnTimer || 0);
  if (sec <= 0) return 0;
  return now + sec * 1000;
}

function syncPlayerMetadata(lobby, secret, pub) {
  const winnersSet = new Set(pub.winners || []);
  const elimSet = new Set(pub.eliminated || []);
  Object.keys(lobby.players || {}).forEach((uid) => {
    const p = lobby.players[uid];
    if (!p) return;
    const hand = secret.fullHands[uid] || [];
    p.cardCount = hand.length;
    if (hand.length !== 1) {
      p.calledUno = false;
    }
    if (winnersSet.has(uid)) {
      p.status = 'won';
    } else if (elimSet.has(uid)) {
      p.status = 'eliminated';
    } else {
      p.status = 'playing';
    }
  });
}

function buildPlayerViews(lobby, secret, pub, now = Date.now()) {
  const views = {};
  const settings = lobby.settings || {};
  const winnersSet = new Set(pub.winners || []);
  const elimSet = new Set(pub.eliminated || []);
  const players = lobby.players || {};
  const matchFinished = pub.phase === 'finished';

  Object.keys(players).forEach((uid) => {
    const p = players[uid];
    if (!p || p.isBot) return;

    const myHand = sortHand(secret.fullHands[uid] || []);
    const isSpectator = matchFinished || winnersSet.has(uid) || elimSet.has(uid);

    // Determine which other hands this player is allowed to see
    const visibleHands = {};
    Object.keys(players).forEach((otherUid) => {
      if (otherUid === uid) return;
      const other = players[otherUid];
      if (!other) return;
      const canSeeTeammate =
        settings.teamCount > 0 &&
        settings.teammatesSeeCards &&
        p.team &&
        other.team &&
        p.team === other.team;
      if (isSpectator || canSeeTeammate) {
        visibleHands[otherUid] = sortHand(secret.fullHands[otherUid] || []);
      }
    });

    const isMyTurn = pub.phase === 'playing' && pub.turnUid === uid;
    const playableSet = new Set();

    if (pub.phase === 'playing' && !isSpectator) {
      if (isMyTurn) {
        if (pub.pendingAction && pub.pendingAction.type === 'drawnCard' && pub.pendingAction.uid === uid) {
          if (isPlayable(pub.pendingAction.card, pub.topCard, pub.activeColor, pub.drawStack, settings)) {
            playableSet.add(pub.pendingAction.card);
          }
        } else if (!pub.pendingAction) {
          myHand.forEach((c) => {
            if (isPlayable(c, pub.topCard, pub.activeColor, pub.drawStack, settings)) {
              playableSet.add(c);
            }
          });
        }
      } else if (settings.jumpIn && !pub.pendingAction) {
        myHand.forEach((c) => {
          if (canJumpIn(c, pub.topCard, pub.activeColor, pub.drawStack, settings)) {
            playableSet.add(c);
          }
        });
      }
    }

    const canCatchUids = [];
    if (pub.phase === 'playing' && !isSpectator) {
      Object.values(players).forEach((other) => {
        if (!other || other.uid === uid) return;
        if (winnersSet.has(other.uid) || elimSet.has(other.uid)) return;
        const otherCount = (secret.fullHands[other.uid] || []).length;
        if (otherCount === 1 && !other.calledUno) {
          canCatchUids.push(other.uid);
        }
      });
    }

    views[uid] = {
      hand: myHand,
      visibleHands,
      playableCards: [...playableSet],
      canCatchUids,
      isSpectator,
      updatedAt: now
    };
  });

  return views;
}

function finalizeMatchIfOver(lobby, secret, pub, now) {
  const remaining = activeSeatOrder(lobby, pub);
  const settings = lobby.settings || {};
  const remainingTeams = new Set(remaining.map((u) => Number(lobby.players?.[u]?.team || 0)).filter(Boolean));
  const onlyOneTeamLeft = settings.teamCount > 0 && settings.teamWinEndsMatch && remaining.length > 0 && remainingTeams.size === 1;

  if ((remaining.length <= 1 || onlyOneTeamLeft) && pub.phase === 'playing') {
    if (remaining.length === 1 && !(pub.winners || []).includes(remaining[0])) {
      // Last standing player: if others won before them, rank them last;
      // if everyone else was eliminated by Mercy Limit, they win!
      if ((pub.winners || []).length === 0) {
        pub.winners = [remaining[0]];
      }
    }
    pub.phase = 'finished';
    pub.turnUid = null;
    pub.turnDeadline = 0;
    pub.pendingAction = null;
    lobby.status = 'finished';

    // Compute team summary if teams enabled
    const teamResults = {};
    if ((lobby.settings?.teamCount || 0) > 0) {
      Object.values(lobby.players || {}).forEach((p) => {
        if (!p || !p.team) return;
        if (!teamResults[p.team]) {
          teamResults[p.team] = { team: p.team, bestRank: 99, totalCards: 0, members: [] };
        }
        const rankIdx = (pub.winners || []).indexOf(p.uid);
        if (rankIdx !== -1 && rankIdx + 1 < teamResults[p.team].bestRank) {
          teamResults[p.team].bestRank = rankIdx + 1;
        }
        teamResults[p.team].totalCards += (secret.fullHands[p.uid] || []).length;
        teamResults[p.team].members.push(p.uid);
      });
    }
    pub.teamResults = Object.keys(teamResults).length > 0 ? teamResults : null;
    pub.finishedAt = now;
  }
}

function checkMercyElimination(lobby, secret, pub, uid, now) {
  if (!lobby.settings?.mercyLimit) return false;
  const hand = secret.fullHands[uid] || [];
  if (hand.length >= MERCY_LIMIT) {
    pub.eliminated = pub.eliminated || [];
    if (!pub.eliminated.includes(uid)) {
      pub.eliminated.push(uid);
      // Recycle cards back into bottom of deck so game keeps flowing
      secret.deck = shuffle([...(secret.deck || []), ...hand]);
      secret.fullHands[uid] = [];
      if (lobby.players[uid]) {
        lobby.players[uid].status = 'eliminated';
        lobby.players[uid].cardCount = 0;
        lobby.players[uid].calledUno = false;
      }
      pub.seq += 1;
      pub.lastAction = {
        seq: pub.seq,
        type: 'eliminated',
        uid,
        ts: now,
        note: `${lobby.players[uid]?.displayName || 'Player'} reached ${MERCY_LIMIT}+ cards (Mercy Eliminated!)`
      };
      return true;
    }
  }
  return false;
}

function initializeGame(lobby, now = Date.now()) {
  const settings = lobby.settings || {};
  const seats = Object.values(lobby.players || {})
    .sort((a, b) => (a.seat ?? 0) - (b.seat ?? 0));

  // Assign teams evenly if team mode ON and any player lacks a valid team
  if (settings.teamCount > 0) {
    seats.forEach((p, idx) => {
      const tNum = Number(p.team);
      if (!tNum || tNum < 1 || tNum > settings.teamCount) {
        p.team = (idx % settings.teamCount) + 1;
      }
      lobby.players[p.uid].team = p.team;
    });
  } else {
    seats.forEach((p) => {
      p.team = 0;
      lobby.players[p.uid].team = 0;
    });
  }

  const startCount = [7, 14].includes(Number(settings.startingCards)) ? Number(settings.startingCards) : STARTING_HAND_SIZE;
  let deck = createDeck(settings.mode || 'normal');
  if (seats.length * startCount + 12 > deck.length) {
    deck = shuffle([...deck, ...createDeck(settings.mode || 'normal')]);
  }
  const fullHands = {};
  seats.forEach((p) => {
    fullHands[p.uid] = [];
    lobby.players[p.uid].calledUno = false;
    lobby.players[p.uid].status = 'playing';
  });

  // Deal starting cards (7 or 14) round-robin
  for (let r = 0; r < startCount; r++) {
    seats.forEach((p) => {
      fullHands[p.uid].push(deck.pop());
    });
  }

  // Flip starting non-wild card (or fallback to any color card)
  let topCard = deck.pop();
  let guard = 0;
  while (parseCard(topCard)?.isWild && guard < 20) {
    deck.unshift(topCard);
    topCard = deck.pop();
    guard++;
  }
  const parsedTop = parseCard(topCard);
  const activeColor = parsedTop && !parsedTop.isWild ? parsedTop.color : 'r';

  const secret = {
    deck,
    discardPile: [topCard],
    fullHands
  };

  const firstUid = seats[0]?.uid || null;
  const pub = {
    phase: 'playing',
    turnUid: firstUid,
    direction: 1,
    activeColor,
    topCard,
    discardTail: [topCard],
    deckCount: secret.deck.length,
    drawStack: { count: 0, type: null },
    pendingAction: null,
    winners: [],
    eliminated: [],
    winningTeam: null,
    teamResults: null,
    turnDeadline: computeDeadline(settings, now),
    startedAt: now,
    seq: 1,
    lastAction: {
      seq: 1,
      type: 'deal',
      uid: firstUid,
      card: topCard,
      color: activeColor,
      count: startCount,
      ts: now,
      note: 'Game started! Cards dealt.'
    }
  };

  lobby.status = 'playing';
  syncPlayerMetadata(lobby, secret, pub);
  const playerViews = buildPlayerViews(lobby, secret, pub, now);
  lobby.gameState = { public: pub, secret, playerViews };
  lobby.lastActivityAt = now;
  return lobby;
}

function advanceTurn(lobby, secret, pub, fromUid, steps, now) {
  finalizeMatchIfOver(lobby, secret, pub, now);
  if (pub.phase !== 'playing') return;
  const order = activeSeatOrder(lobby, pub);
  if (order.length === 0) {
    finalizeMatchIfOver(lobby, secret, pub, now);
    return;
  }
  const nextUid = nextActiveUid(order, fromUid, pub.direction, steps);
  pub.turnUid = nextUid;
  pub.pendingAction = null;
  pub.turnDeadline = computeDeadline(lobby.settings || {}, now);
}

function applyPlayCard(lobby, uid, cardCode, chosenColor, opts = {}) {
  const now = opts.now || Date.now();
  const gs = lobby.gameState;
  
  if (!gs || !gs.public || !gs.secret) return { error: 'Game has not started.' };
  const pub = gs.public;
  const secret = gs.secret;
  const settings = lobby.settings || {};

  if (pub.phase !== 'playing') return { error: 'Game is not in progress.' };
  const player = lobby.players[uid];
  if (!player) return { error: 'Player not in lobby.' };
  if ((pub.winners || []).includes(uid) || (pub.eliminated || []).includes(uid)) {
    return { error: 'You are spectating this match.' };
  }

  const hand = secret.fullHands[uid] || [];
  const cardIndex = hand.indexOf(cardCode);
  if (cardIndex === -1) return { error: 'You do not hold that card.' };

  const parsed = parseCard(cardCode);
  if (!parsed) return { error: 'Invalid card.' };

  if (pub.pendingAction && pub.pendingAction.type === 'swapTarget') {
    return { error: 'Waiting for a player swap target selection.' };
  }

  const isOwnTurn = pub.turnUid === uid;
  let isJump = false;

  if (isOwnTurn) {
    if (pub.pendingAction && pub.pendingAction.type === 'drawnCard') {
      if (pub.pendingAction.uid !== uid || pub.pendingAction.card !== cardCode) {
        return { error: 'You may only play the card you just drew or pass.' };
      }
    }
    if (!isPlayable(cardCode, pub.topCard, pub.activeColor, pub.drawStack, settings)) {
      return { error: 'That card cannot be played right now.' };
    }
  } else {
    if (canJumpIn(cardCode, pub.topCard, pub.activeColor, pub.drawStack, settings)) {
      isJump = true;
    } else {
      return { error: 'It is not your turn.' };
    }
  }

  let nextColor = parsed.color;
  if (parsed.isWild) {
    if (!COLORS.includes(chosenColor)) {
      return { error: 'Choose a valid color (r, b, g, y) for Wild cards.' };
    }
    nextColor = chosenColor;
  }

  // Remove card from hand & push onto discard
  hand.splice(cardIndex, 1);
  secret.fullHands[uid] = hand;
  secret.discardPile.push(cardCode);
  pub.topCard = cardCode;
  pub.activeColor = nextColor;
  pub.discardTail = secret.discardPile.slice(-6);
  pub.pendingAction = null;

  // Reset calledUno if not at 1 card; if down to 1 card, keep false until player hits UNO!
  if (hand.length !== 1) {
    player.calledUno = false;
  }

  const orderBefore = activeSeatOrder(lobby, pub);
  const playerName = player.displayName || 'Player';
  const colorWord = { r: 'Red', b: 'Blue', g: 'Green', y: 'Yellow' }[nextColor] || '';
  let steps = 1;
  let note = isJump ? `${playerName} JUMPED IN with ${cardLabel(cardCode)}!` : `${playerName} played ${cardLabel(cardCode)}.`;
  if (parsed.isWild && colorWord) {
    note += ` Color: ${colorWord}!`;
  }

  // Handle Win (empty hand)
  const emptiedHand = hand.length === 0;
  if (emptiedHand) {
    pub.winners = pub.winners || [];
    if (!pub.winners.includes(uid)) pub.winners.push(uid);
    if (settings.teamCount > 0 && settings.teamWinEndsMatch && player.team > 0) {
      if (!pub.winningTeam) pub.winningTeam = player.team;
      const elimSet = new Set(pub.eliminated || []);
      Object.values(lobby.players || {})
        .filter((p) => p && p.team === player.team && p.uid !== uid && !elimSet.has(p.uid))
        .forEach((p) => {
          if (!pub.winners.includes(p.uid)) pub.winners.push(p.uid);
          const mateHand = secret.fullHands[p.uid] || [];
          if (mateHand.length > 0) {
            secret.deck = shuffle([...(secret.deck || []), ...mateHand]);
            secret.fullHands[p.uid] = [];
          }
        });
      note = `${playerName} won — all of Team ${player.team} wins!`;
    } else {
      note = `${playerName} emptied their hand (#${pub.winners.length})!`;
    }
  }

  // Card effects
  if (parsed.value === 'S') {
    steps = 2;
    note += ' Next player skipped!';
  } else if (parsed.value === 'R') {
    if (orderBefore.length === 2) {
      steps = 2;
      note += ' Reverse acts as Skip!';
    } else {
      pub.direction = (pub.direction || 1) * -1;
      steps = 1;
      note += ' Direction reversed!';
    }
  } else if (parsed.value === '+2') {
    if (settings.stacking) {
      pub.drawStack = {
        count: (pub.drawStack?.count || 0) + 2,
        type: '+2'
      };
      steps = 1;
      note += ` Stack is now +${pub.drawStack.count}!`;
    } else {
      const targetUid = nextActiveUid(orderBefore, uid, pub.direction, 1);
      let targetElim = false;
      if (targetUid && targetUid !== uid) {
        const drawn = drawCards(secret, 2);
        secret.fullHands[targetUid].push(...drawn);
        targetElim = checkMercyElimination(lobby, secret, pub, targetUid, now);
        note += targetElim
          ? ` ${lobby.players[targetUid]?.displayName || 'Next'} drew +2 and hit the Mercy Limit!`
          : ` ${lobby.players[targetUid]?.displayName || 'Next'} draws +2 & skipped!`;
      }
      steps = targetElim ? 1 : 2;
    }
  } else if (cardCode === 'w4') {
    if (settings.stacking) {
      pub.drawStack = {
        count: (pub.drawStack?.count || 0) + 4,
        type: '+4'
      };
      steps = 1;
      note += ` Stack is now +${pub.drawStack.count}!`;
    } else {
      const targetUid = nextActiveUid(orderBefore, uid, pub.direction, 1);
      let targetElim = false;
      if (targetUid && targetUid !== uid) {
        const drawn = drawCards(secret, 4);
        secret.fullHands[targetUid].push(...drawn);
        targetElim = checkMercyElimination(lobby, secret, pub, targetUid, now);
        note += targetElim
          ? ` ${lobby.players[targetUid]?.displayName || 'Next'} drew +4 and hit the Mercy Limit!`
          : ` ${lobby.players[targetUid]?.displayName || 'Next'} draws +4 & skipped!`;
      }
      steps = targetElim ? 1 : 2;
    }
  } else if (settings.rule70 && parsed.value === '0' && !emptiedHand) {
    // Rotate all active hands in play direction
    const active = activeSeatOrder(lobby, pub);
    if (active.length > 1) {
      const snapshots = active.map((u) => secret.fullHands[u] || []);
      active.forEach((u, i) => {
        const srcIdx = (i - pub.direction + active.length) % active.length;
        secret.fullHands[u] = snapshots[srcIdx];
        if (secret.fullHands[u].length === 0 && !pub.winners.includes(u)) {
          pub.winners.push(u);
        }
      });
      note += ' All hands rotated!';
    }
  } else if (settings.rule70 && parsed.value === '7' && !emptiedHand) {
    const others = activeSeatOrder(lobby, pub).filter((u) => u !== uid);
    if (others.length === 1) {
      // Only 1 valid target — swap automatically
      const targetUid = others[0];
      const tmp = secret.fullHands[uid];
      secret.fullHands[uid] = secret.fullHands[targetUid];
      secret.fullHands[targetUid] = tmp;
      note += ` Swapped hands with ${lobby.players[targetUid]?.displayName || 'Player'}!`;
    } else if (others.length > 1) {
      pub.turnUid = uid;
      pub.pendingAction = { type: 'swapTarget', uid, targets: others };
      pub.turnDeadline = computeDeadline(settings, now);
      pub.seq += 1;
      pub.deckCount = secret.deck.length;
      pub.lastAction = {
        seq: pub.seq,
        type: 'play',
        uid,
        card: cardCode,
        color: nextColor,
        isJump,
        ts: now,
        note: `${playerName} played 7 — choosing a player to swap hands with.`
      };
      syncPlayerMetadata(lobby, secret, pub);
      gs.playerViews = buildPlayerViews(lobby, secret, pub, now);
      lobby.lastActivityAt = now;
      return { ok: true, pendingSwap: true };
    }
  }

  pub.seq += 1;
  pub.deckCount = Array.isArray(secret?.deck) ? secret.deck.length : 0;
  pub.lastAction = {
    seq: pub.seq,
    type: emptiedHand ? 'win' : 'play',
    uid,
    card: cardCode,
    color: nextColor,
    isJump,
    ts: now,
    note
  };

  if (emptiedHand) {
    // Advance using orderBefore so index doesn't shift wrongly (skipping any teammates who also just won)
    finalizeMatchIfOver(lobby, secret, pub, now);
    if (pub.phase === 'playing') {
      const stillActive = activeSeatOrder(lobby, pub);
      let pick = null;
      for (let s = steps; s < orderBefore.length + steps; s++) {
        const candidate = nextActiveUid(orderBefore, uid, pub.direction, s);
        if (stillActive.includes(candidate)) {
          pick = candidate;
          break;
        }
      }
      pub.turnUid = pick || stillActive[0];
      pub.turnDeadline = computeDeadline(settings, now);
    }
  } else {
    advanceTurn(lobby, secret, pub, uid, steps, now);
  }

  syncPlayerMetadata(lobby, secret, pub);
  gs.playerViews = buildPlayerViews(lobby, secret, pub, now);
  lobby.lastActivityAt = now;
  return { ok: true };
}

function applySwapTarget(lobby, uid, targetUid, now = Date.now()) {
  const gs = lobby.gameState;
  const pub = gs.public;
  const secret = gs.secret;

  if (pub.phase !== 'playing') return { error: 'Game is not active.' };
  if (!pub.pendingAction || pub.pendingAction.type !== 'swapTarget' || pub.pendingAction.uid !== uid) {
    return { error: 'No hand swap pending for you.' };
  }
  if (!pub.pendingAction.targets.includes(targetUid) || !secret.fullHands[targetUid]) {
    return { error: 'Invalid swap target.' };
  }

  const tmp = secret.fullHands[uid];
  secret.fullHands[uid] = secret.fullHands[targetUid];
  secret.fullHands[targetUid] = tmp;

  pub.seq += 1;
  pub.lastAction = {
    seq: pub.seq,
    type: 'swap',
    uid,
    targetUid,
    ts: now,
    note: `${lobby.players[uid]?.displayName || 'Player'} swapped hands with ${lobby.players[targetUid]?.displayName || 'Player'}!`
  };

  advanceTurn(lobby, secret, pub, uid, 1, now);
  syncPlayerMetadata(lobby, secret, pub);
  gs.playerViews = buildPlayerViews(lobby, secret, pub, now);
  lobby.lastActivityAt = now;
  return { ok: true };
}

function applyDraw(lobby, uid, now = Date.now()) {
  const gs = lobby.gameState;
  const pub = gs.public;
  const secret = gs.secret;
  const settings = lobby.settings || {};

  if (pub.phase !== 'playing') return { error: 'Game is not active.' };
  if (pub.turnUid !== uid) return { error: 'It is not your turn.' };
  if (pub.pendingAction) return { error: 'Finish your current action first.' };

  const player = lobby.players[uid];
  if (!player) return { error: 'Player not found.' };

  // Absorb pending stack penalty if present
  if (pub.drawStack && pub.drawStack.count > 0) {
    const count = pub.drawStack.count;
    const drawn = drawCards(secret, count);
    secret.fullHands[uid].push(...drawn);
    pub.drawStack = { count: 0, type: null };
    player.calledUno = false;

    const elim = checkMercyElimination(lobby, secret, pub, uid, now);
    pub.seq += 1;
    pub.deckCount = secret.deck.length;
    pub.lastAction = {
      seq: pub.seq,
      type: 'draw',
      uid,
      count: drawn.length,
      ts: now,
      note: elim
        ? `${player.displayName} drew +${drawn.length} and hit the Mercy Limit!`
        : `${player.displayName} drew +${drawn.length} penalty cards.`
    };

    advanceTurn(lobby, secret, pub, uid, 1, now);
    syncPlayerMetadata(lobby, secret, pub);
    gs.playerViews = buildPlayerViews(lobby, secret, pub, now);
    lobby.lastActivityAt = now;
    return { ok: true, drawnCount: drawn.length };
  }

  // Normal single draw
  const drawn = drawCards(secret, 1);
  if (drawn.length === 0) {
    advanceTurn(lobby, secret, pub, uid, 1, now);
    syncPlayerMetadata(lobby, secret, pub);
    gs.playerViews = buildPlayerViews(lobby, secret, pub, now);
    lobby.lastActivityAt = now;
    return { ok: true, drawnCount: 0 };
  }

  const card = drawn[0];
  secret.fullHands[uid].push(card);
  player.calledUno = false;
  const elim = checkMercyElimination(lobby, secret, pub, uid, now);
  pub.deckCount = secret.deck.length;

  const playable = !elim && isPlayable(card, pub.topCard, pub.activeColor, pub.drawStack, settings);
  if (playable) {
    pub.pendingAction = { type: 'drawnCard', uid, card };
    pub.turnDeadline = computeDeadline(settings, now);
    pub.seq += 1;
    pub.lastAction = {
      seq: pub.seq,
      type: 'draw',
      uid,
      count: 1,
      ts: now,
      note: `${player.displayName} drew a card.`
    };
  } else {
    pub.seq += 1;
    pub.lastAction = {
      seq: pub.seq,
      type: 'draw',
      uid,
      count: 1,
      ts: now,
      note: elim
        ? `${player.displayName} drew and hit the Mercy Limit!`
        : `${player.displayName} drew a card.`
    };
    advanceTurn(lobby, secret, pub, uid, 1, now);
  }

  syncPlayerMetadata(lobby, secret, pub);
  gs.playerViews = buildPlayerViews(lobby, secret, pub, now);
  lobby.lastActivityAt = now;
  return { ok: true, drawnCount: 1, canPlayDrawn: playable };
}

function applyPass(lobby, uid, now = Date.now()) {
  const gs = lobby.gameState;
  const pub = gs.public;
  const secret = gs.secret;

  if (pub.phase !== 'playing') return { error: 'Game is not active.' };
  if (pub.turnUid !== uid) return { error: 'It is not your turn.' };
  if (!pub.pendingAction || pub.pendingAction.type !== 'drawnCard' || pub.pendingAction.uid !== uid) {
    return { error: 'You must draw before passing.' };
  }

  pub.seq += 1;
  pub.lastAction = {
    seq: pub.seq,
    type: 'pass',
    uid,
    ts: now,
    note: `${lobby.players[uid]?.displayName || 'Player'} passed.`
  };
  advanceTurn(lobby, secret, pub, uid, 1, now);
  syncPlayerMetadata(lobby, secret, pub);
  gs.playerViews = buildPlayerViews(lobby, secret, pub, now);
  lobby.lastActivityAt = now;
  return { ok: true };
}

function applyCallUno(lobby, uid, now = Date.now()) {
  const gs = lobby.gameState;
  const pub = gs.public;
  const secret = gs.secret;
  if (pub.phase !== 'playing') return { error: 'Game is not active.' };
  const player = lobby.players[uid];
  if (!player) return { error: 'Player not found.' };
  const hand = secret.fullHands[uid] || [];
  if (hand.length !== 1) return { error: 'You can only call UNO when you have 1 card left.' };

  player.calledUno = true;
  pub.seq += 1;
  pub.lastAction = {
    seq: pub.seq,
    type: 'uno',
    uid,
    ts: now,
    note: `${player.displayName} called UNO!`
  };
  gs.playerViews = buildPlayerViews(lobby, secret, pub, now);
  lobby.lastActivityAt = now;
  return { ok: true };
}

function applyCatchUno(lobby, callerUid, targetUid, now = Date.now()) {
  const gs = lobby.gameState;
  const pub = gs.public;
  const secret = gs.secret;
  if (pub.phase !== 'playing') return { error: 'Game is not active.' };
  const caller = lobby.players[callerUid];
  const target = lobby.players[targetUid];
  if (!caller || !target) return { error: 'Player not found.' };
  if (callerUid === targetUid) return { error: 'You cannot catch yourself.' };

  const targetHand = secret.fullHands[targetUid] || [];
  if (targetHand.length !== 1 || target.calledUno) {
    return { error: `${target.displayName} is safe.` };
  }

  const drawn = drawCards(secret, 2);
  secret.fullHands[targetUid].push(...drawn);
  target.calledUno = false;
  const targetElim = checkMercyElimination(lobby, secret, pub, targetUid, now);

  pub.seq += 1;
  pub.deckCount = secret.deck.length;
  pub.lastAction = {
    seq: pub.seq,
    type: 'catch',
    uid: callerUid,
    targetUid,
    count: drawn.length,
    ts: now,
    note: targetElim
      ? `${caller.displayName} CAUGHT ${target.displayName} (+${drawn.length}) — Mercy Eliminated!`
      : `${caller.displayName} CAUGHT ${target.displayName}! +${drawn.length} penalty cards!`
  };

  if (targetElim) {
    if (pub.turnUid === targetUid) {
      advanceTurn(lobby, secret, pub, targetUid, 1, now);
    } else {
      finalizeMatchIfOver(lobby, secret, pub, now);
    }
  }

  syncPlayerMetadata(lobby, secret, pub);
  gs.playerViews = buildPlayerViews(lobby, secret, pub, now);
  lobby.lastActivityAt = now;
  return { ok: true };
}

function handlePlayerLeaveMidGame(lobby, uid, now = Date.now()) {
  const gs = lobby.gameState;
  if (!gs || !gs.public || !gs.secret) return;
  const pub = gs.public;
  const secret = gs.secret;

  const orderBefore = activeSeatOrder(lobby, pub);
  const wasTheirTurn = pub.phase === 'playing' && pub.turnUid === uid;
  const nextUidBefore = wasTheirTurn ? nextActiveUid(orderBefore, uid, pub.direction, 1) : null;

  // Recycle leaving player's cards back into the deck
  const hand = secret.fullHands?.[uid] || [];
  if (hand.length > 0) {
    secret.deck = shuffle([...(secret.deck || []), ...hand]);
  }
  if (secret.fullHands) delete secret.fullHands[uid];
  if (gs.playerViews) delete gs.playerViews[uid];
  if (Array.isArray(pub.winners)) pub.winners = pub.winners.filter((u) => u !== uid);
  if (Array.isArray(pub.eliminated)) pub.eliminated = pub.eliminated.filter((u) => u !== uid);
  if (pub.pendingAction && pub.pendingAction.uid === uid) pub.pendingAction = null;

  pub.deckCount = (secret.deck || []).length;
  finalizeMatchIfOver(lobby, secret, pub, now);
  if (pub.phase === 'playing' && wasTheirTurn) {
    const remaining = activeSeatOrder(lobby, pub);
    pub.turnUid = remaining.includes(nextUidBefore) ? nextUidBefore : (remaining[0] || null);
    pub.turnDeadline = computeDeadline(lobby.settings || {}, now);
  }
  pub.seq = (pub.seq || 0) + 1;
  pub.lastAction = {
    seq: pub.seq,
    type: 'leave',
    uid,
    ts: now,
    note: 'A player left the table.'
  };
  syncPlayerMetadata(lobby, secret, pub);
  gs.playerViews = buildPlayerViews(lobby, secret, pub, now);
}

function chooseRandomColor() {
  return COLORS[crypto.randomInt(0, COLORS.length)];
}

function executeAutoTurn(lobby, uid, now = Date.now()) {
  const gs = lobby.gameState;
  const pub = gs.public;
  const secret = gs.secret;
  const settings = lobby.settings || {};

  if (!pub || pub.phase !== 'playing' || pub.turnUid !== uid) {
    return { error: 'Not this player turn.' };
  }

  if (pub.pendingAction && pub.pendingAction.type === 'swapTarget' && pub.pendingAction.uid === uid) {
    const targets = pub.pendingAction.targets || [];
    if (targets.length > 0) {
      const target = targets[crypto.randomInt(0, targets.length)];
      return applySwapTarget(lobby, uid, target, now);
    }
  }

  if (pub.pendingAction && pub.pendingAction.type === 'drawnCard' && pub.pendingAction.uid === uid) {
    const card = pub.pendingAction.card;
    if (isPlayable(card, pub.topCard, pub.activeColor, pub.drawStack, settings)) {
      const p = parseCard(card);
      const res = applyPlayCard(lobby, uid, card, p?.isWild ? chooseRandomColor() : null, { now });
      // Bot calls UNO ~75% of the time if down to 1 card
      if (lobby.players[uid]?.isBot && (secret.fullHands[uid] || []).length === 1 && Math.random() < 0.75) {
        applyCallUno(lobby, uid, now);
      }
      return res;
    }
    return applyPass(lobby, uid, now);
  }

  const hand = secret.fullHands[uid] || [];
  const playable = hand.filter((c) => isPlayable(c, pub.topCard, pub.activeColor, pub.drawStack, settings));

  if (playable.length > 0) {
    const card = playable[crypto.randomInt(0, playable.length)];
    const p = parseCard(card);
    const res = applyPlayCard(lobby, uid, card, p?.isWild ? chooseRandomColor() : null, { now });
    if (lobby.players[uid]?.isBot && (secret.fullHands[uid] || []).length === 1 && Math.random() < 0.75) {
      applyCallUno(lobby, uid, now);
    }
    return res;
  }

  // Draw; if drawn card is playable, immediately play or pass for bots/AFK
  const drawRes = applyDraw(lobby, uid, now);
  if (drawRes.ok && pub.pendingAction && pub.pendingAction.type === 'drawnCard' && pub.pendingAction.uid === uid) {
    const card = pub.pendingAction.card;
    const p = parseCard(card);
    const playRes = applyPlayCard(lobby, uid, card, p?.isWild ? chooseRandomColor() : null, { now });
    if (lobby.players[uid]?.isBot && (secret.fullHands[uid] || []).length === 1 && Math.random() < 0.75) {
      applyCallUno(lobby, uid, now);
    }
    return playRes;
  }
  return drawRes;
}

function cardLabel(code) {
  const c = parseCard(code);
  if (!c) return code;
  if (c.code === 'wW') return 'Wild';
  if (c.code === 'w4') return 'Wild +4';
  const colorName = { r: 'Red', b: 'Blue', g: 'Green', y: 'Yellow' }[c.color] || '';
  const valName = c.value === 'S' ? 'Skip' : c.value === 'R' ? 'Reverse' : c.value;
  return `${colorName} ${valName}`;
}

module.exports = {
  COLORS,
  MERCY_LIMIT,
  STARTING_HAND_SIZE,
  parseCard,
  sortHand,
  isPlayable,
  canJumpIn,
  initializeGame,
  applyPlayCard,
  applySwapTarget,
  applyDraw,
  applyPass,
  applyCallUno,
  applyCatchUno,
  executeAutoTurn,
  handlePlayerLeaveMidGame,
  buildPlayerViews,
  syncPlayerMetadata
};
