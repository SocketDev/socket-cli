import nock from 'nock'

// Unit tests may call local fixtures, including servers on random ports.
nock.disableNetConnect()
nock.enableNetConnect(/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/)
