// Headers for fetching other sites' RSS feeds. They say who we are: the old headers posed as a
// desktop Chrome from a cloud server, which Bleeping Computer, Virus Bulletin and the Guardian
// refuse with a 403 while answering this one. If a site blocks this too, find an official feed
// or retire the source; do not disguise the request.
export const FEED_HEADERS: Record<string, string> = {
  'User-Agent': 'WhatCyber/1.0 (+https://www.whatcyber.com)',
  'Accept': 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};
