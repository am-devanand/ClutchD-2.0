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
local last = redis.call('GET', KEYS[1])
if last then
  if not string.match(last, '^%d+$') or #last > 16 then
    return redis.error_reply('CORRUPT')
  end
  local stamp = tonumber(last)
  if not stamp or stamp ~= stamp or stamp == math.huge or stamp == -math.huge then
    return redis.error_reply('CORRUPT')
  end
  local clock = redis.call('TIME')
  local now = (tonumber(clock[1]) * 1000) + math.floor(tonumber(clock[2]) / 1000)
  if (now - stamp) < tonumber(ARGV[1]) then
    local wait = stamp + tonumber(ARGV[1]) - now
    if wait < 1 then wait = 1 end
    return wait
  end
  redis.call('SET', KEYS[1], now)
  return 0
end
local clock = redis.call('TIME')
redis.call('SET', KEYS[1], (tonumber(clock[1]) * 1000) + math.floor(tonumber(clock[2]) / 1000))
return 0
