import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '../services/supabase';

interface AuthCtx {
  session: Session | null;
  loading: boolean;
  isTeacher: boolean;
  displayName: string;
  refreshProfile: () => Promise<void>;
  recovery: boolean;
  clearRecovery: () => void;
}

const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [displayName, setDisplayName] = useState('');
  const [recovery, setRecovery] = useState(false);

  const isTeacher = Boolean(session?.user && !session.user.is_anonymous);

  async function refreshProfile() {
    const { data: s } = await supabase.auth.getSession();
    if (!s.session?.user || s.session.user.is_anonymous) { setDisplayName(''); return; }
    const { data } = await supabase.from('profiles').select('display_name').eq('id', s.session.user.id).maybeSingle();
    setDisplayName(data?.display_name || s.session.user.email || '');
  }

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
      void refreshProfile();
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === 'PASSWORD_RECOVERY') setRecovery(true);
      if (event === 'SIGNED_IN' || event === 'USER_UPDATED') void refreshProfile();
      if (event === 'SIGNED_OUT') setDisplayName('');
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  return (
    <Ctx.Provider value={{ session, loading, isTeacher, displayName, refreshProfile, recovery, clearRecovery: () => setRecovery(false) }}>
      {children}
    </Ctx.Provider>
  );
}

export function useAuth(): AuthCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth mimo AuthProvider');
  return v;
}
