CREATE OR REPLACE FUNCTION public.admin_bot_edit_person(p_id text, p_kind text, p_field text, p_before jsonb, p_value jsonb) RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
DECLARE r public.school_roster%ROWTYPE; v text; subs text[];
BEGIN
 IF p_kind NOT IN ('student','teacher') OR p_kind IS NULL OR p_field NOT IN ('full_name','grade','section','stream','gender','batch','subjects') OR p_field IS NULL THEN RAISE EXCEPTION 'Invalid edit'; END IF;
 SELECT * INTO r FROM public.school_roster WHERE id=p_id AND kind=p_kind FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Person not found'; END IF;
 IF (to_jsonb(r)->p_field) IS DISTINCT FROM p_before THEN RAISE EXCEPTION 'Details changed; look up the person again'; END IF;
 IF p_value IS NULL THEN RAISE EXCEPTION 'Missing value'; END IF;
 IF p_field='subjects' THEN
  IF p_kind<>'teacher' OR jsonb_typeof(p_value)<>'array' OR jsonb_array_length(p_value) NOT BETWEEN 1 AND 9 THEN RAISE EXCEPTION 'Invalid subjects'; END IF;
  SELECT array_agg(value) INTO subs FROM jsonb_array_elements_text(p_value);
  IF EXISTS (SELECT 1 FROM unnest(subs) s WHERE s NOT IN ('Physics','Chemistry','Biology','Mathematics','English','Geography','History','Economics','SAT')) OR cardinality(subs)<>(SELECT count(DISTINCT s) FROM unnest(subs) s) THEN RAISE EXCEPTION 'Invalid subjects'; END IF;
 ELSE
  IF jsonb_typeof(p_value)<>'string' THEN RAISE EXCEPTION 'Invalid value'; END IF;
  v:=p_value #>> '{}';
  IF v<>btrim(v) OR length(v)<1 OR length(v)>(CASE p_field WHEN 'full_name' THEN 100 WHEN 'batch' THEN 40 WHEN 'section' THEN CASE WHEN p_kind='student' THEN 5 ELSE 10 END ELSE 30 END) THEN RAISE EXCEPTION 'Invalid value'; END IF;
  IF p_field='full_name' AND length(v)<3 OR p_field='grade' AND length(v)>10 OR p_field='section' AND v<>upper(v) OR p_field='gender' AND v NOT IN ('M','F') OR p_field='stream' AND NOT (v IN ('Natural Science','Social Science') OR (p_kind='teacher' AND v='Both')) THEN RAISE EXCEPTION 'Invalid value'; END IF;
 END IF;
 UPDATE public.school_roster SET
  full_name=CASE WHEN p_field='full_name' THEN v ELSE full_name END,
  grade=CASE WHEN p_field='grade' THEN v ELSE grade END,
  section=CASE WHEN p_field='section' THEN v ELSE section END,
  stream=CASE WHEN p_field='stream' THEN v ELSE stream END,
  gender=CASE WHEN p_field='gender' THEN v ELSE gender END,
  batch=CASE WHEN p_field='batch' THEN v ELSE batch END,
  subjects=CASE WHEN p_field='subjects' THEN subs ELSE subjects END
 WHERE id=p_id AND kind=p_kind;
 IF p_kind='student' THEN
  UPDATE public.registered_students SET
   full_name=CASE WHEN p_field='full_name' THEN v ELSE full_name END,
   grade=CASE WHEN p_field='grade' THEN v ELSE grade END,
   section=CASE WHEN p_field='section' THEN v ELSE section END,
   stream=CASE WHEN p_field='stream' THEN v ELSE stream END,
   gender=CASE WHEN p_field='gender' THEN v ELSE gender END
  WHERE student_code=p_id;
 END IF;
END; $$;
REVOKE ALL ON FUNCTION public.admin_bot_edit_person(text,text,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_bot_edit_person(text,text,text,jsonb,jsonb) TO service_role;