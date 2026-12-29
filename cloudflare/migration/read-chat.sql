-- Future use only, after an owner verifies these six source tables are chat-only.
-- Run under a restricted read-only role with a required psql variable chat_schema.
-- Output contains PRIVATE password hashes, sessions, push keys and messages.
-- Never print it, log it, commit it, or save it inside the repository.
\set ON_ERROR_STOP on
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL statement_timeout = '90s';
SELECT json_build_object('table','users','row',row_to_json(r)) FROM
 (SELECT id,username,display_name,last_seen,hide_last_seen,password,provider
  FROM :"chat_schema".users ORDER BY id) r;
SELECT json_build_object('table','refresh_token','row',row_to_json(r)) FROM
 (SELECT id,username,token,expiry_date FROM :"chat_schema".refresh_token ORDER BY id) r;
SELECT json_build_object('table','bell_subscription','row',row_to_json(r)) FROM
 (SELECT username,session_id,endpoint,p256dh,auth,updated_at FROM :"chat_schema".bell_subscription ORDER BY username) r;
SELECT json_build_object('table','chat_attachment','row',row_to_json(r)) FROM
 (SELECT id,sender,receiver,media_type,octet_length(payload) AS byte_length,
     encode(sha256(payload),'hex') AS sha256,encode(payload,'base64') AS payload_base64
  FROM :"chat_schema".chat_attachment ORDER BY id) r;
SELECT json_build_object('table','message','row',row_to_json(r)) FROM
 (SELECT id,sender,receiver,content,timestamp,edited_at,status,reply_to_id,client_message_id
  FROM :"chat_schema".message ORDER BY id) r;
SELECT json_build_object('table','conversation','row',row_to_json(r)) FROM
 (SELECT id,user1,user2,last_message,last_message_time,unread_count_user1,unread_count_user2
  FROM :"chat_schema".conversation ORDER BY id) r;
SELECT json_build_object('table','end','row',json_build_object(
  'users',(SELECT count(*) FROM :"chat_schema".users),
  'refresh_token',(SELECT count(*) FROM :"chat_schema".refresh_token),
  'bell_subscription',(SELECT count(*) FROM :"chat_schema".bell_subscription),
  'chat_attachment',(SELECT count(*) FROM :"chat_schema".chat_attachment),
  'message',(SELECT count(*) FROM :"chat_schema".message),
  'conversation',(SELECT count(*) FROM :"chat_schema".conversation)
));
COMMIT;
