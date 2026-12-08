export const PR_CONFIG = {
  apiUrl: 'https://api.example.test',
  base: 'v1.x',
  body: 'fixture body',
  head: 'npm-publish-v1.5.1',
  repo: 'fixture/release-cli',
  title: 'chore(release): 1.5.1',
  token: 'placeholder',
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

export function pr(
  number: number,
  ref: string,
  fullName = 'fixture/release-cli',
) {
  return { head: { ref, repo: { full_name: fullName } }, number }
}
