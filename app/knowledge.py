from functools import lru_cache
from pinecone import Pinecone, ServerlessSpec
from sentence_transformers import SentenceTransformer
from app.config import settings

@lru_cache()
def clients():
    if not settings.pinecone_api_key:
        raise ValueError("Pinecone API key must be set in environment variables.")

    return (
        SentenceTransformer(settings.embedding_model),
        Pinecone(api_key=settings.pinecone_api_key)
    )


def ensure_index():
    model, pc = clients()

    dimension = model.get_sentence_embedding_dimension()

    if not pc.has_index(settings.pinecone_index):
        pc.create_index(
            name=settings.pinecone_index,
            dimension=dimension,
            metric='cosine',
            spec=ServerlessSpec(cloud='aws', region='us-east-1')
        )

    return pc.Index(settings.pinecone_index)


def embed(texts):
    model, _ = clients()
    return model.encode(texts, convert_to_numpy=True).tolist()


def search_kb(query, top_k=5):
    index = ensure_index()
    vector = embed([query])[0]

    result = index.query(
        vector=vector,
        top_k=top_k,
        include_metadata=True
    )

    return [
        {
            'page': m.metadata.get('page'),
            'text': m.metadata.get('text', ''),
            'score': round(m.score, 3),
            'source': 'Gale Encyclopedia (2002)'
        }
        for m in result.matches
        if m.score >= 0.30
    ]