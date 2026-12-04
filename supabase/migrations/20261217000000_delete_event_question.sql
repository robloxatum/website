-- Live questions: officers can delete a question, with all its answers.
--
-- * delete_event_question(): officers only (the same check as
--   close_event_question). Deletes the question; its answers go with it
--   (question_answers.question_id is ON DELETE CASCADE). Permanent.
-- * An open question is closed by being deleted: the existing
--   event_questions trigger sends the empty "changed" broadcast on
--   question:<event id> (the members' popup re-reads and disappears) and
--   answers:<event id> (officer screens and the projector re-read).

create or replace function public.delete_event_question(p_question_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.is_officer() then
    raise exception 'Only officers can delete questions' using errcode = '42501';
  end if;
  delete from public.event_questions where id = p_question_id;
  if not found then
    raise exception 'Question not found' using errcode = 'P0002';
  end if;
end;
$$;

revoke execute on function public.delete_event_question(uuid) from public, anon;
grant execute on function public.delete_event_question(uuid) to authenticated;
