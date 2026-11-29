// Stands in for @supabase/supabase-js in the offline checks' bundles. They never
// reach Supabase, and the real package warns about Node ≤ 20 on import.
export const createClient = () => {
  throw new Error('an offline check reached for Supabase');
};
