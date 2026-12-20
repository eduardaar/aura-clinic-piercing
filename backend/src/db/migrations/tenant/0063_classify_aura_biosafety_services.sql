-- Classifique apenas os cadastros revisados da Aura Clinic, inclusive inativos.
-- A categoria comercial e classificações já definidas permanecem intactas.
UPDATE services
SET is_perforation = classification.is_perforation
FROM (VALUES
  ('anodização de joias', false),
  ('atualização (troca) de joia', false),
  ('avaliação de piercing ou projeto', false),
  ('colocação de joia adquirida na aura clinic', false),
  ('consulta e avaliação de piercing', false),
  ('consultoria para montagem de orelha (ear styling)', false),
  ('curso individual de body piercing', false),
  ('laserterapia (1 sessão)', false),
  ('limpeza profissional de joias', false),
  ('mentoria para piercers', false),
  ('pacote de 4 sessões de laserterapia', false),
  ('perfuração com joia em titânio grau implante', true),
  ('piercing dental (tooth gem)', false),
  ('remoção de joias difíceis', false),
  ('remoção microdermal', false),
  ('retorno', false),
  ('tratamento de granuloma', false)
) AS classification(name, is_perforation)
WHERE current_schema() = 'tenant_aura_clinic'
  AND services.is_perforation IS NULL
  AND lower(regexp_replace(btrim(services.name), '[[:space:]]+', ' ', 'g')) = classification.name;
