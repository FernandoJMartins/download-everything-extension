# BaixaTudo — baixador de imagens e vídeos

Extensão para Chrome, Edge, Brave e Opera que vasculha a página e baixa **todas** as imagens, vídeos, áudios e streams na **maior qualidade disponível**, direto do servidor de mídia — sem passar por páginas de download nem anúncios.

## Instalação (1 minuto)

1. Abra `chrome://extensions` (no Edge: `edge://extensions`, no Brave: `brave://extensions`).
2. Ative o **Modo do desenvolvedor** (canto superior direito; no Edge fica na lateral esquerda).
3. Clique em **Carregar sem compactação** e escolha esta pasta (`extenbsaotop`).
4. Fixe o ícone da extensão na barra (ícone de quebra-cabeça → alfinete).

Atalho: **Alt + Shift + D** abre a extensão.

## Como usar

- **Botão Baixar sobre a mídia:** passe o mouse em cima de qualquer vídeo ou imagem e clique em **Baixar** — vai direto na melhor qualidade (vídeo baixa vídeo, imagem baixa imagem; banners e anúncios não ganham botão). Dá para desligar em Configurações.

- Abra o site, clique no ícone do BaixaTudo e use **Baixar tudo** — ou selecione só o que quiser (clique nos cards, Shift+clique seleciona um intervalo, Ctrl+A seleciona todos).
- **Baixar como ZIP**: junta tudo (ou só os selecionados) num único `.zip`, sem subpastas. Streams entram já convertidos em `.mp4`. Se algum item falhar, o ZIP inclui um `falhas.txt` explicando qual e por quê.
- **Varredura profunda**: rola a página inteira sozinha para carregar galerias e feeds de rolagem infinita, e depois vasculha de novo.
- **Vídeos em stream**: dê play no vídeo antes de abrir a extensão. Eles aparecem na aba **Streams** (HLS/DASH) e são baixados como um único `.mp4`, na melhor resolução, com áudio e vídeo juntos.
- **Botão direito** em qualquer imagem/vídeo → *BaixaTudo: baixar na melhor qualidade*. Na página → *baixar TODAS as mídias desta página*.
- O número no ícone mostra quantos vídeos/áudios/streams foram detectados na aba.
- Os arquivos vão todos para uma pasta só: `Downloads/BaixaTudo/` (dá para mudar nas configurações; se quiser separar por site, use `BaixaTudo/{site}`).
- Se a conexão cair ou o servidor falhar, a extensão tenta de novo até **3 vezes** (vídeos grandes continuam de onde pararam). Erros definitivos — arquivo inexistente (404), acesso negado, DRM — aparecem na hora, com o motivo.

## O que ela encontra

- `<img>` com `srcset`/`<picture>` (sempre a maior versão), lazy-load (`data-src`, `data-original`, `data-zoom-image`…), miniaturas com link para a imagem grande.
- `<video>`/`<audio>` com várias qualidades (`res`, `label`, 1080p/720p no nome) — escolhe a melhor.
- Fundos CSS, shadow DOM, `<noscript>`, JSON e scripts embutidos, meta tags (`og:image`, `og:video`), recursos carregados pela página e tudo que passa pela rede (detector de rede).
- Versão original de imagens em vários sites: X/Twitter (`name=orig`), Pinterest (`originals`), Reddit, Google/Blogger, Wikipédia, WordPress (`-300x200`), Tumblr, Imgur, Flickr, Amazon, eBay, Shopify, Cloudinary, miniaturas do YouTube e outros.
- Arquivos `blob:` e mídias servidas por service worker (ex.: Telegram Web) são baixados de dentro da própria página.
- Streams HLS (`.m3u8`, inclusive com criptografia AES-128 padrão e áudio separado) e DASH (`.mpd`), convertidos para `.mp4`.
- **X/Twitter**: vídeos dos tweets baixados como MP4 na maior qualidade (já com áudio), inclusive no feed; fotos em tamanho original.
- **RedGifs** (inclusive embutido no Reddit): sempre a versão **HD** com áudio, nunca a SD.
- **Reddit**: vídeos do v.redd.it com áudio e vídeo juntos num único `.mp4`; fotos e galerias em tamanho original.
- Sites com proteção anti-hotlink (ex.: Erome) recebem o cabeçalho `Referer` correto.
- Nunca salva página no lugar de mídia: se o site responder com HTML (bloqueio/redirecionamento), o download é cancelado e a extensão tenta outro método — nada de arquivos `.htm`.
- Anúncios e pixels de rastreamento são ignorados automaticamente.

## Observações

- Se o navegador perguntar **"Baixar vários arquivos?"** para algum site, clique em **Permitir**.
- No Telegram Web, abra a foto/vídeo (visualização em tela cheia) para carregar a versão completa antes de baixar.
- Transmissões ao vivo: é baixado o trecho disponível no momento.
- Conteúdo com **DRM** (Netflix, Prime Video, Spotify, Disney+…) não pode ser baixado — a extensão avisa quando detecta.
- Baixe apenas conteúdo que você tem o direito de guardar.

## Estrutura

| Arquivo | Função |
| --- | --- |
| `manifest.json` | Manifesto (MV3) |
| `background.js` | Detector de rede, fila de downloads, regras de Referer, menus |
| `content/scanner.js` | Varredura da página e rolagem automática |
| `offscreen/offscreen.js` | Motor que baixa e monta HLS/DASH e faz downloads com Referer |
| `lib/mp4.js` | Junta vídeo + áudio separados num único MP4 (sem ffmpeg) |
| `lib/manifests.js` | Leitura de playlists `.m3u8` e manifestos `.mpd` |
| `lib/zip.js` | Gerador de ZIP (com ZIP64 e nomes com acento) |
| `lib/common.js` | Utilitários (tipos, nomes, versões originais, filtros) |
| `lib/mux.min.js` | [mux.js](https://github.com/videojs/mux.js) 7.0.3 (Apache-2.0) — conversão TS → MP4 |
| `popup/` | Interface |
