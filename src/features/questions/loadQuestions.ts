import { supabase } from '../../services/supabase';
import { fetchAll } from '../../services/api';
import type { Question } from '../../types';

export function loadQuestions(): Promise<Question[]> {
  return fetchAll<Question>((from, to) =>
    supabase.from('questions')
      .select('*, question_options(*), question_categories(category_id), question_tags(tag_id)')
      .order('custom_id', { ascending: true, nullsFirst: false })
      .order('created_at', { ascending: true })
      .range(from, to));
}
