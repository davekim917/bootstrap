# Algorithmic trading

Easy to miss:

- **Cancel and replace** that can leave both orders live.
- **No brake on the way out:** no price collar on orders, no halt after repeated broker rejects, no
  check for a crossed market before trading on a quote.
- **Paper and live share state** (positions, files, a database) though the endpoint resolves correctly.
- **Volume not split-adjusted** beside adjusted prices, which bends participation caps.

An edge that vanishes when costs double is a cost risk, not proof the signal is fake.

Never connect with live or paper credentials, and never place, change or cancel an order to prove a
finding.

Not a finding: the same risk check in both the strategy and the router.
