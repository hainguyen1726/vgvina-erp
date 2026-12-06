/// <reference types="vite/client" />
import { createClient } from '@supabase/supabase-js'
import { isHkdSite } from './utils/tenant'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || 'https://api-supabase.vgvina.com'
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiZXhwIjoxOTk5OTk5OTk5fQ.HPccvqH7vJ8u1F4LlLkK2Uo8cCvXajYciaLK8VwXDtM'

const currentSchema = isHkdSite() ? 'hkd' : 'public';

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  db: {
    schema: currentSchema
  }
});

