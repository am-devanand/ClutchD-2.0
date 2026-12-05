-- Canonical copy of the geocoder-budget script.
--
-- The Python (`apps/api/app/core/geocoder_budget.py`) and TypeScript
-- (`apps/web/src/lib/geocoder-budget.ts`) modules embed this exact text,
-- including the single trailing newline, and tests in both tiers compare the
-- three byte-for-byte. Keep the trailing newline.
--
-- Only a missing key is first use. Any present value must be a plain,
-- non-negative integer stamp; NaN, infinity, negative timestamps, decimals,
-- exponents, signs, whitespace and other malformed text fail closed.
--
-- A stamp more than one configured interval ahead of Redis's own clock is
-- treated as corrupt. It is structurally numeric but cannot be a real grant,
-- and accepting it would turn a bad value into an arbitrarily long retry.
-- A stamp within that one-interval window is tolerated for modest clock skew
-- and yields a bounded wait (at most twice the interval).
local last = redis.call('GET', KEYS[1])
if last then
  if not string.match(last, '^%d+$') or #last > 16 then
    return redis.error_reply('CORRUPT')
  end
  local stamp = tonumber(last)
  if not stamp or stamp ~= stamp or stamp == math.huge or stamp == -math.huge then
    return redis.error_reply('CORRUPT')
  end
  local interval = tonumber(ARGV[1])
  if not interval or interval < 1 then
    return redis.error_reply('CORRUPT')
  end
  local clock = redis.call('TIME')
  local now = (tonumber(clock[1]) * 1000) + math.floor(tonumber(clock[2]) / 1000)
  if stamp - now > interval then
    return redis.error_reply('CORRUPT')
  end
  if (now - stamp) < interval then
    local wait = stamp + interval - now
    if wait < 1 then wait = 1 end
    return wait
  end
  redis.call('SET', KEYS[1], now)
  return 0
end
local clock = redis.call('TIME')
redis.call('SET', KEYS[1], (tonumber(clock[1]) * 1000) + math.floor(tonumber(clock[2]) / 1000))
return 0
