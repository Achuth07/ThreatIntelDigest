import { ApiReferenceReact } from '@scalar/api-reference-react';
import '@scalar/api-reference-react/style.css';

// The spec comes from the same origin (/api/v1 is rewritten to the v1 function), so it also works
// in previews and local dev. "Try it" requests go to the server in the spec, api.whatcyber.com.
// Scalar's CSS lives in @layer blocks, so the site's own styles still win outside the reference.
export default function ScalarReference({ dark }: { dark: boolean }) {
  return (
    <ApiReferenceReact
      configuration={{
        url: '/api/v1/openapi.json',
        theme: 'deepSpace',
        darkMode: dark,
        forceDarkModeState: dark ? 'dark' : 'light',
        hideDarkModeToggle: true,
        withDefaultFonts: false,
        hideClientButton: false,
        defaultOpenAllTags: false,
        documentDownloadType: 'json',
        persistAuth: false,
        // Start with an empty key: never prefill a token, and do not keep one between visits.
        authentication: {
          preferredSecurityScheme: 'apiKeyHeader',
          securitySchemes: { apiKeyHeader: { value: '' }, bearerAuth: { token: '' } },
        },
        // No Scalar promotions, hosted AI chat, MCP or telemetry on our docs.
        showDeveloperTools: 'never',
        agent: { disabled: true },
        mcp: { disabled: true },
        telemetry: false,
        metaData: { title: 'WhatCyber API reference' },
      }}
    />
  );
}
