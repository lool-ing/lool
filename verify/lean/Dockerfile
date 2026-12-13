# Authored for lool. Not ported from upstream.
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends curl git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
ARG UID=1000
ARG GID=1000
# Reuse a group the host GID already names (macOS: 20, Debian's dialout).
RUN { getent group ${GID} >/dev/null || groupadd -g ${GID} lean; } \
    && useradd -m -u ${UID} -g ${GID} -d /home/lean lean
USER lean
ENV HOME=/home/lean
# elan pinned by release and hash per architecture; the toolchain is pinned in lean-toolchain.
ARG ELAN=v4.2.4
RUN arch=$(uname -m) && case $arch in \
      x86_64) sha=42b94d4244e8353142c456ec0e4ca6528fd898a6c604d4059f494e706e431f63 ;; \
      aarch64) sha=05febd124d84ebf994b2e7479922a5650b1e950c17ae3bd1ddd776b65bb72bf9 ;; \
      *) echo "no elan build pinned for $arch" >&2; exit 1 ;; \
    esac \
    && cd /tmp && curl -sSfL -o elan.tgz \
      https://github.com/leanprover/elan/releases/download/${ELAN}/elan-$arch-unknown-linux-gnu.tar.gz \
    && echo "$sha  elan.tgz" | sha256sum -c - \
    && tar xzf elan.tgz && ./elan-init -y --default-toolchain none && rm elan.tgz elan-init
ENV PATH=/home/lean/.elan/bin:$PATH
WORKDIR /work
