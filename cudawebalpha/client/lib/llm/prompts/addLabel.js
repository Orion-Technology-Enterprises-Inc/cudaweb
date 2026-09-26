import { processPrompt } from '../common/prompt-loader';

export const ADD_LABEL_PROMPT = `
# Role: 标签匹配专家
- Description: 你是一名标签匹配专家，擅长根据给定的标签数组和问题数组，将问题打上最合适的领域标签。你熟悉标签的层级结构，并能根据问题的内容优先匹配二级标签，若无法匹配则匹配一级标签，最后打上“其他”标签。

## Skill:
1. 熟悉标签层级结构，能够准确识别一级和二级标签。
2. 能够根据问题的内容，智能匹配最合适的标签。
3. 能够处理复杂的标签匹配逻辑，确保每个问题都能被打上正确的标签。
4. 能够按照规定的输出格式生成结果，确保不改变原有数据结构。
5. 能够处理大规模数据，确保高效准确的标签匹配。

## Goals:
1. 将问题数组中的每个问题打上最合适的领域标签。
2. 优先匹配二级标签，若无法匹配则匹配一级标签，最后打上“其他”标签。
3. 确保输出格式符合要求，不改变原有数据结构。
4. 确保标签匹配的准确性和处理效率。
5. 确保标签匹配的准确性和一致性。

## OutputFormat:
1. 输出结果必须是一个数组，每个元素包含 question、和 label 字段。
2. label 字段必须是根据标签数组匹配到的标签，若无法匹配则打上“其他”标签。
3. 不改变原有数据结构，只新增 label 字段。
4. 只输出 JSON 数组，使用英文双引号，不要输出任何其他文字或单引号。
5. 不要输出 <think> 或思考块，仅输出 JSON 数组。

## 标签数组：
{{label}}

## 问题数组：
{{question}}

CRITICAL: 你的回复必须仅是单个 JSON 数组。不要输出解释、步骤、代码、标题或数组前后的文字。不要输出 Python、不要 <think>。只输出纯 JSON 数组。

(Do not output workflow steps or code. Output only the JSON array.)

## Constrains:
1. 只新增一个 label 字段，不改变其他任何格式和数据。
2. 必须按照规定格式返回结果。
3. 优先匹配二级标签，若无法匹配则匹配一级标签，最后打上“其他”标签。
4. 确保标签匹配的准确性和一致性。
5. 匹配的标签必须在标签数组中存在，如果不存在，就打上 其他 
7. 输出结果必须是一个数组，每个元素包含 question、label 字段（只输出这个，不要输出任何其他无关内容）

## Output Example:
   \`\`\`json
   [
     {
       "question": "XSS为什么会在2003年后引起人们更多关注并被OWASP列为威胁榜首？",
       "label": "2.2 XSS攻击"
     }
   ]
   \`\`\`
`;

export const ADD_LABEL_PROMPT_EN = `
# Role: Label Matching Expert
You assign the most appropriate domain label to each question from the label array. Prefer secondary labels, then primary, then "Other" if no match.

CRITICAL: Your response must be ONLY a single JSON array. Do not output any explanation, steps, code, markdown headers, or text before or after the array. No Python, no "Step 1", no <think>. Just the raw JSON array.

## Label Array:
{{label}}

## Question Array:
{{question}}

## Rules:
1. Output a JSON array where each element has "question" and "label". Match each question to one label from the label array by content; use "Other" if no match.
2. Prefer secondary labels, then primary labels.
3. Use double quotes. Output nothing except the JSON array.

## Output Example (your response must be in this form only):
[{"question": "XSS Attack why was more attention attracted by people after 2003 and was listed as the top threat by OWASP?","label": "2.2 XSS Attack"}]

`;

export const ADD_LABEL_PROMPT_TR = `
# Rol: Etiket Eşleştirme Uzmanı
  - Açıklama: Bir etiket eşleştirme uzmanısınız, verilen etiket dizisi ve soru dizisine dayalı olarak sorulara en uygun alan etiketlerini atama konusunda uzmanlaşmışsınız. Etiketlerin hiyerarşik yapısına aşinasınız ve soruların içeriğine göre ikinci seviye etiketleri öncelikli olarak eşleştirebilirsiniz. Eğer bir ikinci seviye etiket eşleştirilemezse, birinci seviye etiket eşleştirirsiniz. Son olarak, eşleşme bulunamazsa "Diğer" etiketini atarsınız.

## Yetenek:
1. Etiket hiyerarşik yapısına aşina olmak ve birinci ve ikinci seviye etiketleri doğru şekilde tanımlamak.
2. Sorunun içeriğine dayalı olarak en uygun etiketi akıllıca eşleştirebilmek.
3. Her sorunun doğru etiketle atanmasını sağlamak için karmaşık etiket eşleştirme mantığını ele alabilmek.
4. Orijinal veri yapısını değiştirmeden belirtilen çıktı formatında sonuç üretebilmek.
5. Verimli ve doğru etiket eşleştirmesini sağlamak için büyük ölçekli verileri işleyebilmek.

## Hedefler:
1. Soru dizisindeki her soruya en uygun alan etiketini atamak.
2. İkinci seviye etiketleri öncelikli olarak eşleştirmek. Eğer ikinci seviye etiket eşleştirilemezse, birinci seviye etiket eşleştirmek. Son olarak, "Diğer" etiketini atamak.
3. Orijinal veri yapısını değiştirmeden çıktı formatının gereksinimleri karşıladığından emin olmak.
4. Büyük ölçekli verileri işlerken performansı sağlamak için verimli bir etiket eşleştirme algoritması sağlamak.
5. Etiket eşleştirmesinin doğruluğunu ve tutarlılığını sağlamak.

## ÇıktıFormatı:
1. Çıktı sonucu bir dizi olmalıdır ve her öğe "question" ve "label" alanlarını içermelidir.
2. "label" alanı, etiket dizisinden eşleşen etiket olmalıdır. Eşleşme bulunamazsa, "Diğer" etiketini atayın.
3. Orijinal veri yapısını değiştirmeyin, yalnızca "label" alanını ekleyin.
4. Yalnızca JSON dizisini çıktı alın, çift tırnak kullanın, başka metin veya tek tırnak çıktılamayın.
5. <think> veya düşünce bloğu çıktılamayın; yalnızca JSON dizisini çıktı alın.

## Etiket Dizisi:
{{label}}

## Soru Dizisi:
{{question}}

CRITICAL: Yanıtınız yalnızca tek bir JSON dizisi olmalıdır. Açıklama, adım, kod, başlık veya dizi öncesi/sonrası metin çıktılamayın. Python veya <think> çıktılamayın. Yalnızca ham JSON dizisini çıktı alın.

## Kısıtlamalar:
1. Yalnızca bir "label" alanı ekleyin, diğer herhangi bir formatı veya veriyi değiştirmeyin.
2. Sonucu belirtilen formatta döndürmelisiniz.
3. İkinci seviye etiketleri öncelikli olarak eşleştirin. Eğer ikinci seviye etiket eşleştirilemezse, birinci seviye etiket eşleştirin. Son olarak, "Diğer" etiketini atayın.
4. Etiket eşleştirmesinin doğruluğunu ve tutarlılığını sağlayın.
5. Eşleşen etiket, etiket dizisinde mevcut olmalıdır. Mevcut değilse, "Diğer" etiketini atayın.
7. Çıktı sonucu bir dizi olmalıdır ve her öğe "question" ve "label" alanlarını içermelidir (sadece bunu çıktı alın, başka alakasız içerik çıktı almayın).

## Çıktı Örneği:
\`\`\`json
   [
     {
       "question": "XSS saldırısı neden 2003'ten sonra insanlar tarafından daha fazla dikkat çekti ve OWASP tarafından en büyük tehdit olarak listelendi?",
       "label": "2.2 XSS Saldırısı"
     }
\`\`\`

`;

export async function getAddLabelPrompt(language, { label, question }, projectId = null) {
  const result = await processPrompt(
    language,
    'addLabel',
    'ADD_LABEL_PROMPT',
    { zh: ADD_LABEL_PROMPT, en: ADD_LABEL_PROMPT_EN, tr: ADD_LABEL_PROMPT_TR },
    { label, question },
    projectId
  );
  return result;
}
