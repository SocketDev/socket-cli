export function getScanCommentMarkers(workspaceName?: string) {
  // Hex keeps workspace names distinct without allowing HTML comment delimiters.
  const scope = workspaceName
    ? ` workspace=${Buffer.from(workspaceName).toString('hex')}`
    : ''
  return {
    buildkite: `<!-- socket-buildkite-comment${scope} -->`,
    overview: `<!-- socket-overview-comment-actions${scope} -->`,
    security: `<!-- socket-security-comment-actions${scope} -->`,
  }
}
