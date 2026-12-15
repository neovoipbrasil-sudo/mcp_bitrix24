# Editor do catálogo no Easypanel

Serviço separado do bot e do formulário, com imagem própria (`Dockerfile.catalogo`).

1. **Criar o serviço:** no projeto do Easypanel, **+ Service → App** (ex.: `catalogo`).
2. **Source:** GitHub, este repositório, branch `main`. **Build:** Dockerfile, arquivo `Dockerfile.catalogo`.
3. **Environment:**

   | Variável | Valor |
   |---|---|
   | `B24_DEFAULT_WEBHOOK` | o mesmo do `.env` (escopo `catalog`) |
   | `ANTHROPIC_API_KEY` | a chave da Anthropic |
   | `CATALOGO_SENHA` | senha de acesso ao editor, com 12 caracteres ou mais |

   Opcional: `CATALOGO_MODEL`. Host, porta e pasta de dados já vêm definidos na imagem.
4. **Mounts:** volume em `/app/dados`. Guarda o histórico das propostas, usado pelo **Desfazer**.
5. **Domains:** aponte o domínio para a porta `3000`, com HTTPS ligado.
6. **Deploy.** Deixe **uma réplica só**: sessões, conversas e propostas pendentes ficam na memória.

## Conferir

- `https://<domínio>/saude` responde `{"ok":true}`.
- A página inicial pede a senha. Depois de entrar, o topo mostra quantos itens ativos foram lidos.

## Se algo falhar

- **O serviço não liga:** veja os logs. Sem `CATALOGO_SENHA`, ou com senha curta, ele se recusa a iniciar.
- **"Origem não permitida" ao entrar:** o proxy na frente está trocando o cabeçalho `Host`.
- **Reiniciar ou publicar de novo:** pede login outra vez e descarta propostas ainda não aplicadas.
  As já aplicadas continuam na lista.
- **Trocar a senha:** mude `CATALOGO_SENHA` e publique de novo; todas as sessões caem.
