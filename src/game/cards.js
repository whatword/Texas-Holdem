'use strict';
const crypto = require('node:crypto');

// 牌以兩個字元的字串表示，例如 'As' (黑桃A)、'Td' (方塊10)、'2c' (梅花2)
const RANK_CHARS = '23456789TJQKA';
const SUITS = ['s', 'h', 'd', 'c'];

function rankOf(card) {
  return RANK_CHARS.indexOf(card[0]) + 2;
}

function createDeck() {
  const deck = [];
  for (const s of SUITS) for (const r of RANK_CHARS) deck.push(r + s);
  return deck;
}

// Fisher-Yates，預設使用密碼學安全的亂數
function shuffle(deck, randomInt = (n) => crypto.randomInt(n)) {
  const a = deck.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function isValidCard(card) {
  return typeof card === 'string' && card.length === 2 &&
    RANK_CHARS.includes(card[0]) && SUITS.includes(card[1]);
}

module.exports = { RANK_CHARS, SUITS, rankOf, createDeck, shuffle, isValidCard };
