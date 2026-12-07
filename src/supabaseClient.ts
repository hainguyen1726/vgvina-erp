/// <reference types="vite/client" />
import { createClient } from '@supabase/supabase-js'
import { isHkdSite } from './utils/tenant'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || 'https://api-supabase.vgvina.com'
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiZXhwIjoxOTk5OTk5OTk5fQ.HPccvqH7vJ8u1F4LlLkK2Uo8cCvXajYciaLK8VwXDtM'

const hkdMode = isHkdSite();
const currentSchema = hkdMode ? 'hkd' : 'public';

const customFetch: typeof fetch = (input, init) => {
  if (hkdMode && typeof window !== 'undefined') {
    const token = window.localStorage?.getItem('hkd_session_token');
    if (token) {
      const headers = new Headers(init?.headers || {});
      headers.set('x-hkd-token', token);
      return fetch(input, { ...init, headers });
    }
  }
  return fetch(input, init);
};

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  db: {
    schema: currentSchema
  },
  global: {
    fetch: customFetch
  }
});

