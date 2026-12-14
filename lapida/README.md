# Lapida — editor de retrato e corpo

App web instalável (PWA) para editar fotos no celular. Todo o processamento é feito no próprio aparelho: as fotos nunca saem do telefone.

## Ferramentas

- **Corpo:** cintura, quadril, pernas, alongar, braços, ombros, busto, volume, cabeça e moldar (empurrar, ampliar, reduzir, restaurar). As guias são posicionadas sozinhas pela detecção de pose.
- **Rosto:** remodelar (afinar rosto, mandíbula, queixo, olhos, nariz, lábios, sorriso, sobrancelhas, testa), olhos (branquear, clarear, olheiras, cor da íris), dentes, lábios, sobrancelhas e olho vermelho.
- **Pele:** retoque mágico, suavizar, corretor de manchas, matificar, tom, blush e cor do cabelo.
- **Editar:** ajustes (luz, cor, nitidez, vinheta, granulação), filtros, fundo (desfoque, P&B, brilho) e cortar/girar.

**Fundo travado** (ligado por padrão nas ferramentas que deformam: as de Corpo, menos Alongar, e o Remodelar do rosto): só a pessoa se mexe. Paredes, portas, horizonte e chão ficam retos, e o espaço que a pessoa deixa ao afinar é preenchido com o fundo ao redor. Toque em "Fundo travado" para soltar.

**Escolher a pessoa:** com mais de uma pessoa na foto, aparece um número sobre cada uma. Toque no número (ou em Todos / 1 / 2… no painel) para mexer só em quem você quiser: as guias vão para essa pessoa e as outras ficam intactas. Vale para corpo, rosto e pele.

Cada ferramenta mostra o resultado ao vivo; ✓ aplica e ✕ descarta. Desfazer/refazer, comparar com o original (segure o botão) e salvamento automático da sessão.

## Instalar no iPhone

1. Abra o endereço do app no **Safari**.
2. Toque em **Compartilhar** → **Adicionar à Tela de Início**.

Na primeira vez que uma ferramenta com IA é usada, o app baixa cerca de 45 MB de modelos; depois disso funciona sem internet.

## Técnico

- WebGL2 (shaders para deformação, pele, cor e máscaras), sem dependências de build: basta servir a pasta por HTTPS.
- Detecção de rosto (478 pontos), pose e segmentação por [MediaPipe Tasks Vision](https://developers.google.com/mediapipe) 1.2.3 (licença Apache 2.0, em `vendor/mediapipe/LICENSE`), com modelos em `models/`.
- Para testar no computador: `python3 -m http.server` dentro desta pasta e abrir `http://localhost:8000`.
