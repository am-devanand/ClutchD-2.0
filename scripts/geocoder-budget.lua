local last = redis.call('GET', KEYS[1])
-- An empty string is a key that exists with no usable value: treat it exactly
-- like a missing key (first use) rather than like corruption.
if last and last ~= '' then
  local stamp = tonumber(last)
  if not stamp then return redis.error_reply('CORRUPT') end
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
