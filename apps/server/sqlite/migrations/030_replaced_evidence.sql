-- Screenshots of a Session result that a newer result replaced. Only the card of the
-- current result draws its screenshots, so nothing opens these. `reachWorkGoal` drops
-- them from now on; this removes the ones stored before that. Delivered files and
-- attachments have other ids and stay. The file keeps its size: SQLite writes new rows
-- into the freed pages.
DELETE FROM documents
WHERE substr(document_id, 1, 9) = 'evidence_'
  AND (chat_id, document_id) NOT IN (
    SELECT json_extract(records.value, '$.workChatId'), json_extract(shot.value, '$.id')
    FROM records, json_each(records.value, '$.goalReport.evidence') AS shot
    WHERE records.collection = 'workHandoffs' AND json_extract(records.value, '$.workChatId') IS NOT NULL
  );

PRAGMA user_version = 30;
