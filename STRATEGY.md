# Strategy

The bot tracks BTC cash, exact integer quantities for ETH/SOL/RAY, latest closes, entry fills, pending orders and the rolling equity peak. Orders are resolved before the new candle is evaluated and only fill when the same asset returns exactly one 15-minute step later; buys reserve unfilled spend and all fills use integer arithmetic with the 0.3% fee.

For each asset it computes 6- and 18-period EMAs from up to 40 closes. It buys 30% of equity after a bullish EMA cross when the candle closes up, with at most two concurrent positions. If no position has ever been opened after roughly 200 input lines, it can instead buy the strongest positive 12-candle momentum asset on an up candle. Entries are paused for 12 steps after portfolio equity falls more than 3% below its running peak.

Held positions are closed on a bearish EMA cross, a close more than 2.5% below the highest close since entry, a gain above 4% from fill, or the portfolio drawdown guard. Sell orders request a full exit. Any remaining positions are left for the ledger's end-of-window liquidation. The indicators and thresholds are deterministic and use no clock, randomness, network, or future data.