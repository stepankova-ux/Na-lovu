import { useAuth } from './useAuth';
import { useAsync } from './useAsync';
import { supabase } from '../services/supabase';

/** Návrat pouze z vlastní učitelské zkoušky; funguje také po obnovení stránky. */
export function useTestQuizBack(competitionId: string, isTest?: boolean): string | null {
  const { session, isTeacher } = useAuth();
  const uid = isTeacher ? session?.user.id : undefined;
  const lookup = useAsync(async () => {
    if (!uid || isTest !== true) return null;
    const { data, error } = await supabase.from('competitions')
      .select('id,quiz_id,owner_id')
      .eq('id', competitionId)
      .eq('is_test', true)
      .eq('owner_id', uid)
      .maybeSingle();
    if (error) throw error;
    return data;
  }, [competitionId, uid, isTest]);
  const row = lookup.data;
  return uid && isTest && row?.id === competitionId && row.owner_id === uid && row.quiz_id
    ? `/ucitel/kvizy/${row.quiz_id}?tab=timer`
    : null;
}
