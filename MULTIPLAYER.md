# Mushoku Tensei Online: integração atual

## Arquitetura publicada
- O jogo é servido como arquivo estático pelo GitHub Pages e pelo binding ASSETS da Cloudflare.
- O multiplayer usa WebSocket em `/ws` e um Durable Object (`RoomHub`) definido em `src/index.js`.
- Não há um segundo servidor Node rodando no projeto Cloudflare.

## O que foi aproveitado do ZIP original
- A ideia de salas com limite de participantes.
- Persistência do estado dos NPCs por sala.
- Eleição automática do anfitrião da sala quando a conexão muda.
- Limites de tamanho de mensagem e validação dos dados recebidos.

## O que não foi copiado diretamente
O ZIP foi feito para Node.js 22.5+, usa `node:http`, `node:sqlite`, filesystem e um servidor WebSocket próprio. Esses componentes não são plug-and-play dentro de um Worker. Copiar `server/server.js` para o Worker criaria duas arquiteturas incompatíveis.

O pacote também descreve contas e saves na nuvem. Essas APIs não estão implementadas no Worker atual e continuam pendentes; não são necessárias para o transporte básico de movimento/chat/NPCs e não foram simuladas como se estivessem prontas.

## Melhorias aplicadas nesta revisão
- Atualizações de posição passam a enviar somente a presença do jogador que mudou, em vez de reenviar a lista completa da sala para todos.
- A lista completa continua sendo enviada quando alguém entra ou sai.
- O cliente mantém a lista local de jogadores e aplica atualizações parciais sem apagar os demais.
- Limites por tipo de mensagem reduzem spam e tráfego excessivo.
- O nome exibido no chat vem da presença registrada pelo servidor, não de um nome livre enviado no pacote de chat.
- Mensagens de chat removem caracteres de controle e respeitam o limite de 140 caracteres.

## Limites conhecidos
- A simulação de monstros ainda é distribuída entre clientes; o servidor retransmite os eventos e não é uma simulação autoritativa completa.
- Contas e saves em nuvem do ZIP original ainda não foram migrados para Cloudflare.
- O teste real de latência e de múltiplos dispositivos precisa ser feito após o deploy da nova revisão.
