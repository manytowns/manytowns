FROM scratch

# Export the context after Docker applies .dockerignore. The verification script
# uses a synthetic context, so no developer credentials or private assets are
# ever offered to the builder during this test.
COPY . /context
