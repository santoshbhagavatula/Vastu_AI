const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = 3000;

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 🔑 YOUR API KEYS
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
const REPLICATE_API_TOKEN = 'r8_76XqC4fTl64bFEvmLhK8wF427qeGix23Zhtyg';
const ANTHROPIC_API_KEY   = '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';

// ── Setup ──────────────────────────────
app.use(cors());
app.use(express.json({ limit: '20mb' }));
app.use(express.static(path.join(__dirname, 'public')));


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// ROUTE 1 — Read Blueprint with Claude Vision
// Receives: base64 blueprint image
// Returns:  list of rooms Claude detected
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
app.post('/api/read-blueprint', async (req, res) => {
  const { image } = req.body;
  if (!image) return res.status(400).json({ error: 'No blueprint image provided.' });

  console.log('\n🏠 Reading blueprint with Claude Vision...');

  // Strip the base64 header (data:image/png;base64,...)
  const base64Data = image.split(',')[1];
  const mediaType  = image.split(';')[0].split(':')[1] || 'image/jpeg';

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-5-20250929',
        max_tokens: 1024,
        messages: [{
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: mediaType,
                data: base64Data
              }
            },
            {
              type: 'text',
              text: `You are an expert architect analyzing a floor plan or blueprint.
Look at this blueprint carefully and identify ALL rooms and spaces visible.

Respond ONLY with a valid JSON object in this exact format, nothing else:
{
  "rooms": ["Living Room", "Kitchen", "Master Bedroom"],
  "totalRooms": 3,
  "notes": "A brief one-line description of the overall layout"
}

Rules:
- Use common Indian home room names where applicable (e.g. Pooja Room, not Prayer Room)
- Include all spaces: bathrooms, balconies, store rooms, passages
- If you cannot read the blueprint clearly, still make your best guess
- Maximum 12 rooms
- Return ONLY the JSON, no explanation`
            }
          ]
        }]
      })
    });

    if (!response.ok) {
      const err = await response.json();
      console.error('❌ Claude API error:', err);
      return res.status(response.status).json({ error: 'Claude API error', details: err });
    }

    const data = await response.json();
    const text = data.content[0].text.trim();
    console.log('✅ Claude response:', text);

    // Parse the JSON Claude returned
    const parsed = JSON.parse(text.replace(/```json|```/g, '').trim());
    return res.json({ success: true, ...parsed });

  } catch (err) {
    console.error('💥 Blueprint reading error:', err.message);
    res.status(500).json({ error: 'Failed to read blueprint', details: err.message });
  }
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// ROUTE 2 — Generate ONE room render
// Receives: roomName + style + optional blueprint image
// Returns:  image URL from Replicate
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
app.post('/api/generate-room', async (req, res) => {
  const { room, style, image } = req.body;
  if (!room || !style) return res.status(400).json({ error: 'room and style are required.' });

  const prompt = buildRoomPrompt(room, style);
  console.log(`\n🎨 Generating: ${room} in ${style} style`);
  console.log('📝 Prompt:', prompt.substring(0, 80) + '...');

  try {
    const createResponse = await fetch(
      'https://api.replicate.com/v1/predictions',
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${REPLICATE_API_TOKEN}`,
          'Content-Type': 'application/json',
          'Prefer': 'wait'
        },
        body: JSON.stringify({
          version: '76604baddc85b1b4616e1c6475eca080da339c8875bd4996705440484a6eac38',
          input: {
            image: image || null,
            prompt: prompt,
            num_inference_steps: 50,
            guidance_scale: 15,
            prompt_strength: 0.8,
            negative_prompt: 'lowres, watermark, text, deformed, blurry, ugly, out of focus'
          }
        })
      }
    );

    if (!createResponse.ok) {
      const err = await createResponse.json();
      console.error('❌ Replicate error:', err);
      return res.status(createResponse.status).json({ error: 'Replicate error', details: err });
    }

    let prediction = await createResponse.json();
    console.log('✅ Prediction ID:', prediction.id);

    // Poll until done
    while (prediction.status !== 'succeeded' && prediction.status !== 'failed') {
      console.log('🔄 Status:', prediction.status);
      await new Promise(r => setTimeout(r, 2000));
      const poll = await fetch(
        `https://api.replicate.com/v1/predictions/${prediction.id}`,
        { headers: { 'Authorization': `Bearer ${REPLICATE_API_TOKEN}` } }
      );
      prediction = await poll.json();
    }

    if (prediction.status === 'failed') {
      return res.status(500).json({ error: 'Generation failed', details: prediction.error });
    }

    const imageUrl = Array.isArray(prediction.output) ? prediction.output[0] : prediction.output;
    console.log(`🏠 ${room} ready:`, imageUrl);
    return res.json({ success: true, room, imageUrl });

  } catch (err) {
    console.error('💥 Room generation error:', err.message);
    res.status(500).json({ error: 'Room generation failed', details: err.message });
  }
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// ROUTE 3 — Single room redesign (existing feature)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
app.post('/api/generate', async (req, res) => {
  const { prompt, image } = req.body;
  if (!prompt) return res.status(400).json({ error: 'No prompt provided.' });
  if (!image)  return res.status(400).json({ error: 'No room image provided.' });

  console.log('\n🎨 Single room generation');
  console.log('📝 Prompt:', prompt.substring(0, 80) + '...');

  try {
    const createResponse = await fetch(
      'https://api.replicate.com/v1/predictions',
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${REPLICATE_API_TOKEN}`,
          'Content-Type': 'application/json',
          'Prefer': 'wait'
        },
        body: JSON.stringify({
          version: '76604baddc85b1b4616e1c6475eca080da339c8875bd4996705440484a6eac38',
          input: {
            image,
            prompt,
            num_inference_steps: 50,
            guidance_scale: 15,
            prompt_strength: 0.8,
            negative_prompt: 'lowres, watermark, text, deformed, blurry, ugly, out of focus'
          }
        })
      }
    );

    if (!createResponse.ok) {
      const err = await createResponse.json();
      return res.status(createResponse.status).json({ error: 'Replicate error', details: err });
    }

    let prediction = await createResponse.json();

    while (prediction.status !== 'succeeded' && prediction.status !== 'failed') {
      await new Promise(r => setTimeout(r, 2000));
      const poll = await fetch(
        `https://api.replicate.com/v1/predictions/${prediction.id}`,
        { headers: { 'Authorization': `Bearer ${REPLICATE_API_TOKEN}` } }
      );
      prediction = await poll.json();
    }

    if (prediction.status === 'failed') {
      return res.status(500).json({ error: 'Generation failed', details: prediction.error });
    }

    const imageUrl = Array.isArray(prediction.output) ? prediction.output[0] : prediction.output;
    return res.json({ success: true, imageUrl, predictionId: prediction.id });

  } catch (err) {
    res.status(500).json({ error: 'Something went wrong', details: err.message });
  }
});


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// PROMPT BUILDER — per room + style
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
function buildRoomPrompt(room, style) {
  const r = room.toLowerCase();

  const styleDetails = {
    'Indian Traditional': 'Indian traditional style, rich teak wood furniture, brass and copper accents, jali lattice screens, silk cushions in jewel tones, terracotta tiles, hand-painted motifs, warm amber lighting',
    'Modern Minimalist':  'modern minimalist style, clean straight lines, neutral white and warm grey palette, low-profile furniture, hidden storage, matte black fixtures, polished concrete, large windows',
    'Scandinavian':       'Scandinavian hygge style, light birch wood, white walls, chunky knit throws, sheepskin rugs, rattan pendant lamps, potted plants, soft diffused natural light',
    'Bohemian Eclectic':  'bohemian eclectic style, layered patterned rugs, macrame wall hangings, rattan furniture, terracotta plant pots, earthy ochre and burnt sienna tones, global textiles',
    'Luxury Art Deco':    'luxury Art Deco style, geometric patterns, jewel tone velvet in emerald and sapphire, polished brass fixtures, marble surfaces, lacquered dark wood, statement chandelier',
    'Modern with Indian Touch': 'contemporary fusion style, clean modern layout, terracotta and ivory palette, block-print cushions, carved wooden feature panel, ikat throws, warm cultured atmosphere'
  };

  const roomDetails = {
    'living room':    'spacious living room with sofa, coffee table, accent chairs, TV unit and decorative elements',
    'hall':           'welcoming entrance hall with console table, mirror, coat storage and decorative lighting',
    'kitchen':        'fully equipped modular kitchen with cabinets, countertop, backsplash, sink and appliances',
    'dining room':    'elegant dining room with dining table, chairs, sideboard and pendant lighting above the table',
    'dining area':    'elegant dining area with dining table, chairs and pendant lighting',
    'master bedroom': 'luxurious master bedroom with king bed, bedside tables, wardrobe, dresser and soft lighting',
    'bedroom':        'comfortable bedroom with bed, bedside tables, wardrobe and cozy lighting',
    'bathroom':       'clean modern bathroom with vanity, mirror, shower area, tiles and smart storage',
    'pooja room':     'serene pooja room with wooden mandir unit, brass diyas, flower offerings and soft devotional lighting',
    'balcony':        'cozy balcony with outdoor seating, plants, string lights and a relaxing atmosphere',
    'study':          'productive study room with desk, ergonomic chair, bookshelves and focused task lighting',
    'store room':     'organised store room with smart shelving, storage boxes and efficient space utilisation',
    'passage':        'stylish passage corridor with wall art, accent lighting and clean flooring'
  };

  const roomDesc = roomDetails[r] || `beautiful ${r} with appropriate furniture and decor`;
  const styleDesc = styleDetails[style] || 'elegant modern style';

  return `Beautiful ${roomDesc}, ${styleDesc}, photorealistic 3D interior render, architectural digest quality, 8K ultra detailed, professional interior photography, wide angle perspective view`;
}


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// ROUTE 4 — Health Check
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    replicate: REPLICATE_API_TOKEN !== 'r8_PASTE_YOUR_REPLICATE_TOKEN' ? '✅' : '❌',
    anthropic: ANTHROPIC_API_KEY   !== 'sk-ant-PASTE_YOUR_ANTHROPIC_KEY' ? '✅' : '❌',
    features: ['single-room-redesign', 'blueprint-reading', 'room-by-room-generation']
  });
});


// ── Start ──
app.listen(PORT, () => {
  console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('🏠  Vastu Studio — Level 2 Ready!');
  console.log(`🌐  Open:      http://localhost:${PORT}`);
  console.log(`🔑  Replicate: ${REPLICATE_API_TOKEN !== 'r8_PASTE_YOUR_REPLICATE_TOKEN' ? '✅ Set' : '❌ Add token!'}`);
  console.log(`🤖  Anthropic: ${ANTHROPIC_API_KEY   !== 'sk-ant-PASTE_YOUR_ANTHROPIC_KEY' ? '✅ Set' : '❌ Add key!'}`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
});
