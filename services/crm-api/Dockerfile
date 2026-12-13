# Distroless runtime: no shell, no package manager, runs as a non-root user.
# In the pipeline both the base image and the built image are pinned by digest.
FROM gcr.io/distroless/nodejs22-debian12:nonroot
WORKDIR /app
COPY server.js ./
ENV PORT=8080
EXPOSE 8080
USER nonroot
CMD ["server.js"]
