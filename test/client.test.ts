import { strict as assert } from 'node:assert'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import { createClient } from '../generated/wallets/client'
import { requestAccessToken } from '../src/accessToken'
import Paradym from '../src/client'
import ProjectsParadym from '../src/projects/client'

describe('Client', () => {
  const originalFetch = globalThis.fetch
  let requests: Request[] = []

  beforeEach(() => {
    requests = []
    globalThis.fetch = async (request) => {
      requests.push(request as Request)
      return Response.json({ data: [] })
    }
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('should use the api key and base url of each instance', async () => {
    const first = new Paradym({ apiKey: 'first-key', baseUrl: 'https://first.example' })
    const second = new Paradym({ apiKey: 'second-key', baseUrl: 'https://second.example' })

    await first.wallets.getAll()
    await second.wallets.getAll()
    await first.webhooks.subscriptions.getAll({ path: { walletId: 'wallet' } })

    assert.deepEqual(
      requests.map((request) => [new URL(request.url).origin, request.headers.get('x-access-token')]),
      [
        ['https://first.example', 'first-key'],
        ['https://second.example', 'second-key'],
        ['https://first.example', 'first-key'],
      ]
    )
  })

  it('should use the client passed to a call', async () => {
    const paradym = new Paradym({ apiKey: 'instance-key', baseUrl: 'https://instance.example' })
    const client = createClient({ baseUrl: 'https://call.example', headers: { 'x-access-token': 'call-key' } })

    await paradym.wallets.getAll({ client })

    assert.deepEqual(
      requests.map((request) => [new URL(request.url).origin, request.headers.get('x-access-token')]),
      [['https://call.example', 'call-key']]
    )
  })

  it('should send an access token to the routes that accept one', async () => {
    const paradym = new Paradym({ accessToken: 'access-token', baseUrl: 'https://instance.example' })

    await paradym.templates.presentations.getAll({ path: { walletId: 'wallet' } })
    await paradym.wallets.getAll()

    assert.deepEqual(
      requests.map((request) => [request.headers.get('authorization'), request.headers.get('x-access-token')]),
      [
        ['Bearer access-token', null],
        [null, null],
      ]
    )
  })

  it('should use the api key and base url of each deprecated projects instance', async () => {
    const first = new ProjectsParadym({ apiKey: 'first-key', baseUrl: 'https://first.example' })
    const second = new ProjectsParadym({ apiKey: 'second-key', baseUrl: 'https://second.example' })

    await first.projects.getAllProjects()
    await second.projects.getAllProjects()

    assert.deepEqual(
      requests.map((request) => [new URL(request.url).origin, request.headers.get('x-access-token')]),
      [
        ['https://first.example', 'first-key'],
        ['https://second.example', 'second-key'],
      ]
    )
  })
})

describe('OAuth client credentials', () => {
  const originalFetch = globalThis.fetch
  let requests: Request[] = []
  let tokenEndpointStatus = 200
  let apiStatus = 200

  const tokenRequests = () => requests.filter((request) => new URL(request.url).pathname === '/oauth/token')
  const apiAuthorizations = () =>
    requests
      .filter((request) => new URL(request.url).pathname !== '/oauth/token')
      .map((request) => request.headers.get('authorization'))

  const callApi = (paradym: Paradym) => paradym.templates.presentations.getAll({ path: { walletId: 'wallet' } })

  beforeEach(() => {
    requests = []
    tokenEndpointStatus = 200
    apiStatus = 200
    globalThis.fetch = async (input) => {
      const request = input as Request
      requests.push(request)

      if (new URL(request.url).pathname === '/oauth/token') {
        return tokenEndpointStatus === 200
          ? Response.json({ access_token: `token-${tokenRequests().length}`, token_type: 'Bearer', expires_in: 3600 })
          : Response.json({ error: 'invalid_client' }, { status: tokenEndpointStatus })
      }

      return Response.json(apiStatus === 200 ? { data: [] } : { title: 'Unauthorized' }, { status: apiStatus })
    }
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    mock.timers.reset()
  })

  it('should request an access token with client_secret_basic', async () => {
    const response = await requestAccessToken({
      clientId: 'client',
      clientSecret: 'se:cret+',
      baseUrl: 'https://instance.example',
    })

    assert.deepEqual(response, { access_token: 'token-1', token_type: 'Bearer', expires_in: 3600 })
    const [request] = requests
    assert.strictEqual(request.url, 'https://instance.example/oauth/token')
    assert.strictEqual(request.method, 'POST')
    assert.strictEqual(request.headers.get('authorization'), `Basic ${btoa('client:se%3Acret%2B')}`)
    assert.strictEqual(request.headers.get('content-type'), 'application/x-www-form-urlencoded')
    assert.strictEqual(await request.text(), 'grant_type=client_credentials')
  })

  it('should throw the error of the token endpoint', async () => {
    tokenEndpointStatus = 401

    await assert.rejects(requestAccessToken({ clientId: 'client', clientSecret: 'secret' }), {
      error: 'invalid_client',
    })
  })

  it('should share one access token between calls', async () => {
    const paradym = new Paradym({ clientId: 'client', clientSecret: 'secret', baseUrl: 'https://instance.example' })

    await Promise.all([callApi(paradym), callApi(paradym)])
    await callApi(paradym)

    assert.strictEqual(tokenRequests().length, 1)
    assert.deepEqual(apiAuthorizations(), ['Bearer token-1', 'Bearer token-1', 'Bearer token-1'])
  })

  it('should request a new access token a minute before it expires', async () => {
    mock.timers.enable({ apis: ['Date'], now: 0 })
    const paradym = new Paradym({ clientId: 'client', clientSecret: 'secret', baseUrl: 'https://instance.example' })

    await callApi(paradym)
    mock.timers.tick((3600 - 60) * 1000 - 1)
    await callApi(paradym)
    mock.timers.tick(1)
    await callApi(paradym)

    assert.deepEqual(apiAuthorizations(), ['Bearer token-1', 'Bearer token-1', 'Bearer token-2'])
  })

  it('should request a new access token after the API refuses one', async () => {
    const paradym = new Paradym({ clientId: 'client', clientSecret: 'secret', baseUrl: 'https://instance.example' })

    await callApi(paradym)
    apiStatus = 401
    await assert.rejects(callApi(paradym))
    apiStatus = 200
    await callApi(paradym)

    assert.deepEqual(apiAuthorizations(), ['Bearer token-1', 'Bearer token-1', 'Bearer token-2'])
  })

  it('should request an access token again after a failed request', async () => {
    const paradym = new Paradym({ clientId: 'client', clientSecret: 'secret', baseUrl: 'https://instance.example' })

    tokenEndpointStatus = 401
    await assert.rejects(callApi(paradym), { error: 'invalid_client' })
    tokenEndpointStatus = 200
    await callApi(paradym)

    assert.deepEqual(apiAuthorizations(), ['Bearer token-2'])
  })
})
