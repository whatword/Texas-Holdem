'use strict';
const { createServer } = require('./server/server');

const port = Number(process.env.PORT) || 3000;
const app = createServer({
  room: {
    turnTimeMs: Number(process.env.TURN_TIME_MS) || 30000,
    table: {
      smallBlind: Number(process.env.SMALL_BLIND) || 10,
      bigBlind: Number(process.env.BIG_BLIND) || 20,
      buyIn: Number(process.env.BUY_IN) || 1000,
    },
  },
});
app.listen(port).then((p) => console.log(`德州撲克伺服器已啟動： http://localhost:${p}`));
