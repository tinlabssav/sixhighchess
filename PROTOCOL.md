# Turrifex online protocol (draft, to be refined in milestone 2)

JSON over WebSocket. Client to server: `join {gameId, token?, name?}`, `move {notation}`, `resign`, `takebackRequest`, `takebackAnswer {accept}`, `rematchOffer`, `ping`.
Server to client: `snapshot {config, moves[], clock{left{r,w}, running, serverTime}, result, you: 'r'|'w'|'spectator'}`, `move {notation, clock}`, `result {...}`,
`takebackOffered`, `error {code}`, `pong {serverTime}`.
Rules: all validation on the server with the engine; errors are codes (the engine's IllegalMoveError codes plus NOT_YOUR_TURN, NOT_A_PLAYER, RATE_LIMITED).
